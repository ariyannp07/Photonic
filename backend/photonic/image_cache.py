"""In-memory caches for decoded pixel data.

Decoded images are large — a 2400px proxy is 30 MB, a full-res 40MP frame is
321 MB — so these are deliberately small, bounded LRUs rather than a disk cache.
Re-decoding a proxy costs ~1.3 s, which is cheaper than managing gigabytes of
cache files for a 111-image folder.

Thumbnails are the exception: they are tiny and wanted on every startup, so they
do go to disk.
"""

from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Callable, Generic, TypeVar

import numpy as np

from .catalog import state_dir

T = TypeVar("T")

# 12 proxies ≈ 360 MB. Sized so stepping back and forth through a run of frames
# keeps hitting the cache, since a miss costs a ~1.7 s RAW decode while a hit
# costs ~40 ms.
PROXY_CACHE_SIZE = 12
# One full-res frame at a time; a second would be another 321 MB.
FULL_CACHE_SIZE = 1


class LRUCache(Generic[T]):
    """A bounded, thread-safe LRU.

    Locked because uvicorn serves requests from a thread pool, and two browser
    requests for the same image on open would otherwise both decode it.
    """

    def __init__(self, capacity: int) -> None:
        if capacity < 1:
            raise ValueError("capacity must be at least 1")
        self._capacity = capacity
        self._items: OrderedDict[str, T] = OrderedDict()
        self._lock = threading.RLock()

    def get_or_compute(self, key: str, compute: Callable[[], T]) -> T:
        with self._lock:
            if key in self._items:
                self._items.move_to_end(key)
                return self._items[key]

        # Computed outside the lock so a slow decode does not stall other keys.
        value = compute()

        with self._lock:
            if key not in self._items:
                self._items[key] = value
                while len(self._items) > self._capacity:
                    self._items.popitem(last=False)
            else:
                self._items.move_to_end(key)
            return self._items[key]

    def invalidate(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)


def file_key(path: Path) -> str:
    """Cache key that changes when the file does.

    Uses path plus mtime plus size rather than hashing contents: hashing a 40 MB
    RAF on every request would cost more than the decode it is meant to skip.
    """
    stat = path.stat()
    raw = f"{path.resolve()}:{stat.st_mtime_ns}:{stat.st_size}"
    return hashlib.sha1(raw.encode()).hexdigest()


proxy_cache: LRUCache[np.ndarray] = LRUCache(PROXY_CACHE_SIZE)
full_cache: LRUCache[np.ndarray] = LRUCache(FULL_CACHE_SIZE)


def thumb_path(folder: Path, image_id: str) -> Path:
    path = state_dir(folder) / "thumbs"
    path.mkdir(parents=True, exist_ok=True)
    return path / f"{image_id}.jpg"


def cached_thumbnail(folder: Path, image_id: str, compute: Callable[[], bytes]) -> bytes:
    """Return thumbnail bytes, generating and caching to disk on first use."""
    path = thumb_path(folder, image_id)
    if path.exists():
        try:
            return path.read_bytes()
        except OSError:
            pass  # Fall through and regenerate.

    data = compute()
    temporary = path.with_suffix(".jpg.tmp")
    try:
        temporary.write_bytes(data)
        temporary.replace(path)
    except OSError:
        pass  # A cache write failure must not fail the request.
    return data
