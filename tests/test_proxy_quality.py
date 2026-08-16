"""The editing proxy, and not serving a stale one after the decode changes."""

from __future__ import annotations

import numpy as np

from photonic import image_cache
from photonic.image_cache import (
    PROXY_CACHE_VERSION,
    proxy_dir,
    proxy_disk_path,
    prune_stale_proxies,
    read_disk_proxy,
    write_disk_proxy,
)


def _proxy(shape=(8, 12, 4)) -> np.ndarray:
    return np.full(shape, 0.25, dtype=np.float16)


def test_a_written_proxy_reads_back(tmp_path) -> None:
    write_disk_proxy(tmp_path, "abc", _proxy())
    loaded = read_disk_proxy(tmp_path, "abc")

    assert loaded is not None
    assert loaded.shape == (8, 12, 4)
    assert loaded.dtype == np.float16


def test_a_proxy_from_an_older_decode_is_not_served(tmp_path) -> None:
    # The bug this guards against is silent: an improved decode ships, and
    # every photo keeps showing the old one because the file is already there.
    stale = proxy_dir(tmp_path) / f"abc-v{PROXY_CACHE_VERSION - 1}.npy"
    with open(stale, "wb") as handle:
        np.save(handle, _proxy(), allow_pickle=False)

    assert read_disk_proxy(tmp_path, "abc") is None


def test_pruning_removes_older_versions_and_keeps_the_current_one(tmp_path) -> None:
    write_disk_proxy(tmp_path, "keep", _proxy())
    for version in (PROXY_CACHE_VERSION - 1, PROXY_CACHE_VERSION - 2):
        path = proxy_dir(tmp_path) / f"old-v{version}.npy"
        with open(path, "wb") as handle:
            np.save(handle, _proxy(), allow_pickle=False)

    assert prune_stale_proxies(tmp_path) == 2
    assert proxy_disk_path(tmp_path, "keep").exists()
    assert read_disk_proxy(tmp_path, "keep") is not None


def test_pruning_leaves_everything_that_is_not_a_proxy_alone(tmp_path) -> None:
    # It runs at startup inside the user's photo folder; it must be incapable
    # of touching anything but its own cache files.
    keeper = proxy_dir(tmp_path) / "notes.txt"
    keeper.write_text("not a proxy")
    edits = tmp_path / ".photonic" / "edits"
    edits.mkdir(parents=True, exist_ok=True)
    sidecar = edits / "DSCF0001.xmp"
    sidecar.write_text("<xmp/>")

    prune_stale_proxies(tmp_path)

    assert keeper.exists()
    assert sidecar.exists()


def test_pruning_an_empty_folder_is_harmless(tmp_path) -> None:
    assert prune_stale_proxies(tmp_path) == 0


def test_the_cache_version_moved_with_the_decode() -> None:
    # v2 is the full-size demosaic. If the decode changes again without this
    # moving, every user keeps the previous rendering forever.
    assert image_cache.PROXY_CACHE_VERSION >= 2
