"""Caches for decoded pixel data.

Decoding a 40 MP X-Trans frame to an editing proxy costs ~2.4 s on the target
machine, so the goal is to pay it once per photo, ever.

Three tiers:

  * **Memory LRU** — instant, bounded by RAM.
  * **Disk** — ~30 MB per proxy, read back in ~40 ms. Survives restarts, so a
    folder worked on yesterday opens instantly today.
  * **Decode** — the ~2.4 s target-machine path, taken only the first time a
    photo is seen.

The disk tier is what makes browsing a shoot feel immediate regardless of the
order photos are clicked in. It costs real disk (~3.4 GB for 111 frames), which
is a deliberate trade: it is reclaimable at any time and the folder still works
without it.

Full-resolution frames are memory-only — one is 321 MB, and they are wanted only
during an export.
"""

from __future__ import annotations

import hashlib
import logging
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Callable, Generic, TypeVar

import numpy as np

from .catalog import state_dir

logger = logging.getLogger(__name__)

T = TypeVar("T")

# 16 proxies ≈ 480 MB resident. Beyond this the disk tier takes over, which is
# only ~40 ms slower and costs no memory at all.
PROXY_CACHE_SIZE = 16
# One full-res frame at a time; a second would be another 321 MB.
FULL_CACHE_SIZE = 1

# Bumped when the decode settings or proxy size change, so stale cache files are
# ignored rather than silently rendering with yesterday's pipeline.
# Bumped when the decode changes, so cached proxies from an older, worse
# decode are ignored rather than silently served forever. v2: the proxy is
# demosaiced at full size and downscaled, instead of half-size demosaiced.
PROXY_CACHE_VERSION = 2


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

    def __contains__(self, key: str) -> bool:
        with self._lock:
            return key in self._items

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


def proxy_dir(folder: Path) -> Path:
    path = state_dir(folder) / "proxies"
    path.mkdir(parents=True, exist_ok=True)
    return path


def proxy_disk_path(folder: Path, key: str) -> Path:
    return proxy_dir(folder) / f"{key}-v{PROXY_CACHE_VERSION}.npy"


def prune_stale_proxies(folder: Path) -> int:
    """Delete cached proxies written by an older decode, returning the count.

    Bumping the version makes old files unreachable rather than wrong, so
    without this they would sit in `.photonic/proxies/` forever — 3 GB of a
    decode nothing will ever read again. Scoped to that directory and to the
    `.npy` files this module writes; nothing else is touched.
    """
    suffix = f"-v{PROXY_CACHE_VERSION}.npy"
    removed = 0
    for path in proxy_dir(folder).glob("*.npy"):
        if path.name.endswith(suffix):
            continue
        try:
            path.unlink()
            removed += 1
        except OSError as exc:
            logger.warning("could not remove stale proxy %s (%s)", path.name, exc)

    if removed:
        logger.info("removed %d proxy file(s) from an older decode", removed)
    return removed


def read_disk_proxy(folder: Path, key: str) -> np.ndarray | None:
    """Load a cached proxy, or None if it is absent or unusable."""
    path = proxy_disk_path(folder, key)
    if not path.exists():
        return None
    try:
        array = np.load(path, allow_pickle=False)
    except (OSError, ValueError, EOFError) as exc:
        # A truncated file from an interrupted write is not worth keeping.
        logger.warning("discarding unreadable proxy cache %s (%s)", path.name, exc)
        path.unlink(missing_ok=True)
        return None

    if array.ndim != 3 or array.shape[2] != 4 or array.dtype != np.float16:
        logger.warning("discarding malformed proxy cache %s", path.name)
        path.unlink(missing_ok=True)
        return None
    return array


def write_disk_proxy(folder: Path, key: str, array: np.ndarray) -> None:
    """Persist a decoded proxy. Failure here is never fatal — the image still
    renders, it just has to be decoded again next time."""
    path = proxy_disk_path(folder, key)
    temporary = path.with_suffix(".npy.tmp")
    try:
        # Written through a file handle rather than by path: np.save appends
        # ".npy" to any filename that lacks it, so passing the temporary path
        # directly produces "...npy.tmp.npy" and the rename below then fails.
        with open(temporary, "wb") as handle:
            np.save(handle, array, allow_pickle=False)
        temporary.replace(path)
    except OSError as exc:
        logger.warning("could not write proxy cache for %s (%s)", key, exc)
        temporary.unlink(missing_ok=True)


def disk_cache_size(folder: Path) -> tuple[int, int]:
    """(file count, total bytes) currently held on disk."""
    files = list(proxy_dir(folder).glob("*.npy"))
    return len(files), sum(path.stat().st_size for path in files if path.exists())


def clear_disk_cache(folder: Path) -> int:
    """Delete every cached proxy and return how many were removed."""
    removed = 0
    for path in proxy_dir(folder).glob("*.npy*"):
        try:
            path.unlink()
            removed += 1
        except OSError:
            pass
    proxy_cache.clear()
    return removed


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
