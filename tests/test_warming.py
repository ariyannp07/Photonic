"""Disk caching and background warming — what makes a folder quick to browse.

A cold RAW decode is ~2.4 s on the target machine. Prefetching neighbours helps
when stepping forward through a shoot; clicking around the filmstrip, which is
how culling actually works, hit a cold decode every time. These cover the two
mechanisms that fix it:
a decode is written to disk so it is paid once ever, and the rest of the folder
is warmed in the background with what is on screen jumping the queue.
"""

import threading
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from photonic.app import create_app
from photonic.catalog import ImageEntry
from photonic.image_cache import (
    clear_disk_cache,
    disk_cache_size,
    proxy_cache,
    proxy_disk_path,
    read_disk_proxy,
    write_disk_proxy,
)
from photonic.warming import Warmer


def sample_proxy(width: int = 8, height: int = 6) -> np.ndarray:
    return np.linspace(0, 1, width * height * 4, dtype=np.float16).reshape(height, width, 4)


# ------------------------------------------------------------------ disk tier


def test_disk_proxy_round_trips(tmp_path: Path) -> None:
    original = sample_proxy()
    write_disk_proxy(tmp_path, "abc", original)

    loaded = read_disk_proxy(tmp_path, "abc")
    assert loaded is not None
    np.testing.assert_array_equal(loaded, original)
    assert loaded.dtype == np.float16


def test_missing_disk_proxy_returns_none(tmp_path: Path) -> None:
    assert read_disk_proxy(tmp_path, "never-written") is None


def test_truncated_cache_file_is_discarded(tmp_path: Path) -> None:
    """An interrupted write must not poison the cache forever."""
    write_disk_proxy(tmp_path, "abc", sample_proxy())
    path = proxy_disk_path(tmp_path, "abc")
    path.write_bytes(path.read_bytes()[:20])

    assert read_disk_proxy(tmp_path, "abc") is None
    assert not path.exists(), "the bad file should be removed, not retried forever"


def test_wrong_shaped_cache_file_is_discarded(tmp_path: Path) -> None:
    path = proxy_disk_path(tmp_path, "abc")
    np.save(path, np.zeros((4, 4), dtype=np.float16), allow_pickle=False)

    assert read_disk_proxy(tmp_path, "abc") is None


def test_cache_size_and_clearing(tmp_path: Path) -> None:
    write_disk_proxy(tmp_path, "one", sample_proxy())
    write_disk_proxy(tmp_path, "two", sample_proxy())

    count, total = disk_cache_size(tmp_path)
    assert count == 2
    assert total > 0

    assert clear_disk_cache(tmp_path) == 2
    assert disk_cache_size(tmp_path) == (0, 0)


def test_a_write_failure_is_not_fatal(tmp_path: Path, monkeypatch) -> None:
    def boom(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(np, "save", boom)
    write_disk_proxy(tmp_path, "abc", sample_proxy())  # must not raise

    assert read_disk_proxy(tmp_path, "abc") is None


# -------------------------------------------------------------------- warmer


def entries(count: int) -> list[ImageEntry]:
    return [
        ImageEntry(id=f"IMG{i:03d}", raw_path=Path(f"/tmp/IMG{i:03d}.RAF"), jpeg_path=None)
        for i in range(count)
    ]


class FakeDecoder:
    """Records decode order so priority can be asserted."""

    def __init__(self) -> None:
        self.decoded: list[str] = []
        self.ready: set[str] = set()
        self.lock = threading.Lock()
        self.gate = threading.Event()
        self.gate.set()

    def decode(self, entry: ImageEntry) -> None:
        self.gate.wait(timeout=5)
        with self.lock:
            self.decoded.append(entry.id)
            self.ready.add(entry.id)

    def is_ready(self, entry: ImageEntry) -> bool:
        with self.lock:
            return entry.id in self.ready


def wait_until(predicate, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def test_warmer_decodes_the_whole_folder() -> None:
    decoder = FakeDecoder()
    warmer = Warmer(lambda: entries(6), decoder.decode, decoder.is_ready, workers=2)
    warmer.start()
    warmer.refresh()

    assert wait_until(lambda: len(decoder.decoded) == 6)
    warmer.stop()
    assert set(decoder.decoded) == {entry.id for entry in entries(6)}


def test_warmer_skips_what_is_already_cached() -> None:
    decoder = FakeDecoder()
    decoder.ready = {"IMG000", "IMG001"}
    warmer = Warmer(lambda: entries(4), decoder.decode, decoder.is_ready, workers=1)
    warmer.start()
    warmer.refresh()

    assert wait_until(lambda: len(decoder.decoded) == 2)
    warmer.stop()
    assert "IMG000" not in decoder.decoded


def test_visible_photos_jump_the_queue() -> None:
    """The whole point: what is on screen is what gets decoded next."""
    decoder = FakeDecoder()
    decoder.gate.clear()  # hold the workers so the queue can be reordered
    warmer = Warmer(lambda: entries(20), decoder.decode, decoder.is_ready, workers=1)
    warmer.start()
    warmer.refresh()

    warmer.prioritise(["IMG017", "IMG018"])
    decoder.gate.set()

    assert wait_until(lambda: len(decoder.decoded) >= 3)
    warmer.stop()
    assert "IMG017" in decoder.decoded[:3]


def test_status_reports_progress() -> None:
    decoder = FakeDecoder()
    warmer = Warmer(lambda: entries(5), decoder.decode, decoder.is_ready, workers=1)
    warmer.start()
    warmer.refresh()
    assert wait_until(lambda: warmer.status().ready == 5)
    warmer.stop()

    status = warmer.status()
    assert status.total == 5
    assert status.remaining == 0


def test_a_failing_photo_does_not_kill_the_worker() -> None:
    decoder = FakeDecoder()
    original = decoder.decode

    def sometimes_fails(entry: ImageEntry) -> None:
        if entry.id == "IMG001":
            raise ValueError("corrupt file")
        original(entry)

    warmer = Warmer(lambda: entries(4), sometimes_fails, decoder.is_ready, workers=1)
    warmer.start()
    warmer.refresh()

    assert wait_until(lambda: len(decoder.decoded) == 3)
    warmer.stop()
    assert "IMG001" not in decoder.decoded


def test_prioritising_an_unknown_id_is_harmless() -> None:
    decoder = FakeDecoder()
    warmer = Warmer(lambda: entries(3), decoder.decode, decoder.is_ready, workers=1)
    warmer.start()
    warmer.refresh()
    warmer.prioritise(["NOT_A_PHOTO"])

    assert wait_until(lambda: len(decoder.decoded) == 3)
    warmer.stop()


# ----------------------------------------------------------------------- API


def test_warm_status_endpoint(client: TestClient) -> None:
    body = client.get("/api/warm").json()

    assert body["total"] == 2
    assert "ready" in body and "cacheBytes" in body


def test_prioritise_endpoint(client: TestClient) -> None:
    assert client.post("/api/warm/prioritise", json={"ids": ["SHOT0001"]}).status_code == 200


def test_cache_can_be_cleared_through_the_api(client: TestClient, photo_folder: Path) -> None:
    client.get("/api/proxy/SHOT0001")
    assert disk_cache_size(photo_folder)[0] == 1

    assert client.delete("/api/cache").json()["removed"] >= 1
    assert disk_cache_size(photo_folder)[0] == 0


def test_second_open_comes_from_disk_not_a_decode(
    client: TestClient, photo_folder: Path, monkeypatch
) -> None:
    """The behaviour the whole feature exists for."""
    client.get("/api/proxy/SHOT0001")
    proxy_cache.clear()  # forget the memory tier, keeping the disk one

    from photonic import state as state_module

    def fail(*args, **kwargs):
        raise AssertionError("decoded again despite a warm disk cache")

    monkeypatch.setattr(state_module, "decode_proxy", fail)

    assert client.get("/api/proxy/SHOT0001").status_code == 200


@pytest.mark.parametrize("endpoint", ["/api/warm", "/api/images"])
def test_endpoints_work_with_warming_disabled(client: TestClient, endpoint: str) -> None:
    assert client.get(endpoint).status_code == 200
