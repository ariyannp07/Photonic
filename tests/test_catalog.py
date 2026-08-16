from pathlib import Path

import pytest

from photonic.catalog import CatalogError, ImageEntry, scan_folder


def touch(folder: Path, name: str) -> Path:
    path = folder / name
    path.write_bytes(b"stub")
    return path


def test_pairs_raw_with_matching_jpeg(tmp_path: Path) -> None:
    touch(tmp_path, "DSCF0452.RAF")
    touch(tmp_path, "DSCF0452.JPG")

    entries = scan_folder(tmp_path)

    assert len(entries) == 1
    assert entries[0].id == "DSCF0452"
    assert entries[0].raw_path is not None
    assert entries[0].jpeg_path is not None


def test_raw_is_the_primary_path_when_both_exist(tmp_path: Path) -> None:
    touch(tmp_path, "DSCF0452.RAF")
    touch(tmp_path, "DSCF0452.JPG")

    entry = scan_folder(tmp_path)[0]

    assert entry.primary_path.suffix == ".RAF"
    assert entry.has_raw


def test_unpaired_files_still_appear(tmp_path: Path) -> None:
    touch(tmp_path, "only_raw.RAF")
    touch(tmp_path, "only_jpeg.JPG")

    entries = {entry.id: entry for entry in scan_folder(tmp_path)}

    assert entries["only_raw"].jpeg_path is None
    assert entries["only_jpeg"].raw_path is None
    assert not entries["only_jpeg"].has_raw


def test_ignores_sidecars_and_hidden_files(tmp_path: Path) -> None:
    touch(tmp_path, "DSCF0452.RAF")
    touch(tmp_path, "DSCF0452.RAF.xmp")
    touch(tmp_path, ".DS_Store")

    entries = scan_folder(tmp_path)

    assert [entry.id for entry in entries] == ["DSCF0452"]


def test_entries_are_sorted_by_id(tmp_path: Path) -> None:
    for name in ("DSCF0999.RAF", "DSCF0001.RAF", "DSCF0500.RAF"):
        touch(tmp_path, name)

    assert [entry.id for entry in scan_folder(tmp_path)] == [
        "DSCF0001",
        "DSCF0500",
        "DSCF0999",
    ]


def test_does_not_recurse_into_subfolders(tmp_path: Path) -> None:
    touch(tmp_path, "top.RAF")
    nested = tmp_path / "Exported"
    nested.mkdir()
    touch(nested, "nested.RAF")

    assert [entry.id for entry in scan_folder(tmp_path)] == ["top"]


def test_missing_folder_raises(tmp_path: Path) -> None:
    with pytest.raises(CatalogError, match="does not exist"):
        scan_folder(tmp_path / "nope")


def test_file_instead_of_folder_raises(tmp_path: Path) -> None:
    target = touch(tmp_path, "file.RAF")
    with pytest.raises(CatalogError, match="not a directory"):
        scan_folder(target)


def test_entry_without_files_rejects_primary_path() -> None:
    entry = ImageEntry(id="ghost", raw_path=None, jpeg_path=None)
    with pytest.raises(ValueError):
        _ = entry.primary_path
