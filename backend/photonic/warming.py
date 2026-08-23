"""Background decoding, so a folder becomes instant to browse.

Opening a photo for the first time costs ~2.4 s of RAW decode on the target
machine. Prefetching only the neighbours helps when stepping forward through a
shoot, but not when clicking around the filmstrip — which is how culling
actually works.

So the whole folder is decoded in the background and written to the disk cache,
and the UI reports which photos are on screen so those jump the queue. The
result is that the frames a user is about to click are almost always ready, and
after one pass the entire folder is permanently instant.

Deliberately a small number of workers: warming must never make the photo the
user just clicked slower, and that request is served on its own thread.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .catalog import ImageEntry

logger = logging.getLogger(__name__)

WORKER_COUNT = 2


@dataclass(frozen=True)
class WarmStatus:
    total: int
    ready: int
    running: bool

    @property
    def remaining(self) -> int:
        return max(0, self.total - self.ready)


class Warmer:
    """Decodes a folder's proxies in the background, newest request first."""

    def __init__(
        self,
        entries: Callable[[], list[ImageEntry]],
        decode: Callable[[ImageEntry], None],
        is_ready: Callable[[ImageEntry], bool],
        workers: int = WORKER_COUNT,
    ) -> None:
        self._entries = entries
        self._decode = decode
        self._is_ready = is_ready
        self._workers = workers

        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        # Ordered most-urgent-first. A list rather than a PriorityQueue because
        # prioritising means moving existing items to the front, not adding.
        self._queue: list[str] = []
        self._index: dict[str, ImageEntry] = {}
        self._in_flight: set[str] = set()
        self._stop = False
        self._threads: list[threading.Thread] = []

    def start(self) -> None:
        if self._threads:
            return
        for number in range(self._workers):
            thread = threading.Thread(
                target=self._run, name=f"photonic-warm-{number}", daemon=True
            )
            thread.start()
            self._threads.append(thread)

    def stop(self) -> None:
        with self._wake:
            self._stop = True
            self._wake.notify_all()

    def refresh(self) -> None:
        """Queue everything in the folder that is not already cached."""
        entries = self._entries()
        with self._wake:
            self._index = {entry.id: entry for entry in entries}
            known = set(self._queue) | self._in_flight
            for entry in entries:
                if entry.id not in known and not self._is_ready(entry):
                    self._queue.append(entry.id)
            self._wake.notify_all()

    def prioritise(self, image_ids: list[str]) -> None:
        """Move these to the front — they are what the user can see."""
        with self._wake:
            urgent = [
                image_id
                for image_id in image_ids
                if image_id in self._index and image_id not in self._in_flight
            ]
            if not urgent:
                return
            remaining = [item for item in self._queue if item not in set(urgent)]
            # Anything already cached is dropped by the worker, so queueing an
            # id that turns out to be ready is free.
            self._queue = urgent + remaining
            self._wake.notify_all()

    def status(self) -> WarmStatus:
        entries = self._entries()
        ready = sum(1 for entry in entries if self._is_ready(entry))
        with self._lock:
            running = bool(self._queue or self._in_flight)
        return WarmStatus(total=len(entries), ready=ready, running=running)

    def _next(self) -> ImageEntry | None:
        with self._wake:
            while not self._stop and not self._queue:
                self._wake.wait(timeout=5.0)
            if self._stop or not self._queue:
                return None

            image_id = self._queue.pop(0)
            entry = self._index.get(image_id)
            if entry is None:
                return None
            self._in_flight.add(image_id)
            return entry

    def _run(self) -> None:
        while not self._stop:
            entry = self._next()
            if entry is None:
                continue
            try:
                if not self._is_ready(entry):
                    self._decode(entry)
            except Exception as exc:  # noqa: BLE001 - a bad file must not kill the worker
                logger.info("could not warm %s: %s", entry.id, exc)
            finally:
                with self._wake:
                    self._in_flight.discard(entry.id)


def build_warmer(folder: Path, state) -> Warmer:  # noqa: ANN001 - avoids a circular import
    _ = folder
    return Warmer(
        entries=lambda: state.entries,
        decode=lambda entry: state.proxy(entry),
        is_ready=lambda entry: state.is_cached(entry),
    )
