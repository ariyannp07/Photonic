"""Application state: which folder is open, and what is in it.

Kept separate from the HTTP layer so routes stay thin and the catalog can be
refreshed without touching FastAPI.
"""

from __future__ import annotations

import threading
from pathlib import Path

import numpy as np

from .catalog import ImageEntry, scan_folder
from .image_cache import (
    file_key,
    full_cache,
    prune_stale_proxies,
    proxy_cache,
    proxy_disk_path,
    read_disk_proxy,
    write_disk_proxy,
)
from .raw_decode import decode_full, decode_proxy


class AppState:
    """The open photo folder and its catalog.

    Image IDs from the client are always resolved through `entry()`, never
    joined onto a path, so a crafted ID cannot escape the folder.
    """

    def __init__(self, folder: Path) -> None:
        self.folder = folder.expanduser().resolve()
        self._entries: dict[str, ImageEntry] = {}
        self._lock = threading.RLock()
        prune_stale_proxies(self.folder)
        self.refresh()

    def refresh(self) -> list[ImageEntry]:
        entries = scan_folder(self.folder)
        with self._lock:
            self._entries = {entry.id: entry for entry in entries}
        return entries

    @property
    def entries(self) -> list[ImageEntry]:
        with self._lock:
            return list(self._entries.values())

    def entry(self, image_id: str) -> ImageEntry | None:
        with self._lock:
            return self._entries.get(image_id)

    def proxy(self, entry: ImageEntry, use_jpeg: bool = False) -> np.ndarray:
        """Linear proxy for an image: memory, then disk, then decode.

        The disk tier is what makes clicking around a shoot feel immediate — a
        photo is decoded once ever, not once per session.
        """
        path = entry.jpeg_path if (use_jpeg and entry.jpeg_path) else entry.primary_path
        key = file_key(path)

        def load() -> np.ndarray:
            cached = read_disk_proxy(self.folder, key)
            if cached is not None:
                return cached
            decoded = decode_proxy(path)
            write_disk_proxy(self.folder, key, decoded)
            return decoded

        return proxy_cache.get_or_compute(key, load)

    def is_cached(self, entry: ImageEntry) -> bool:
        """True when opening this photo will not need a decode."""
        key = file_key(entry.primary_path)
        return (
            key in proxy_cache or proxy_disk_path(self.folder, key).exists()
        )

    def full(self, entry: ImageEntry, use_jpeg: bool = False) -> np.ndarray:
        """Cached full-resolution linear image. Expensive; one at a time."""
        path = entry.jpeg_path if (use_jpeg and entry.jpeg_path) else entry.primary_path
        return full_cache.get_or_compute(file_key(path), lambda: decode_full(path))
