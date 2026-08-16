import io
from pathlib import Path

import piexif
import pytest
from PIL import Image

from photonic.export_writer import write_export


def camera_jpeg(path: Path) -> Path:
    """A JPEG carrying the kind of EXIF a camera writes, including a thumbnail
    and a non-identity orientation."""
    image = Image.new("RGB", (120, 80), (90, 110, 130))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=90)

    thumbnail = io.BytesIO()
    image.resize((40, 27)).save(thumbnail, format="JPEG", quality=70)

    exif = {
        "0th": {
            piexif.ImageIFD.Make: b"FUJIFILM",
            piexif.ImageIFD.Model: b"X-T50",
            piexif.ImageIFD.Orientation: 6,
        },
        "Exif": {
            piexif.ExifIFD.ISOSpeedRatings: 400,
            piexif.ExifIFD.FNumber: (28, 10),
        },
        "GPS": {},
        "1st": {},
        "thumbnail": thumbnail.getvalue(),
    }

    out = io.BytesIO()
    piexif.insert(piexif.dump(exif), buffer.getvalue(), out)
    path.write_bytes(out.getvalue())
    return path


def rendered_jpeg() -> bytes:
    """Stands in for what the browser hands back: pixels, no metadata."""
    buffer = io.BytesIO()
    Image.new("RGB", (120, 80), (200, 190, 170)).save(buffer, format="JPEG", quality=95)
    return buffer.getvalue()


def test_writes_into_the_exported_folder(tmp_path: Path) -> None:
    path = write_export(tmp_path, "DSCF0452", rendered_jpeg())

    assert path.parent == tmp_path / "Exported"
    assert path.name == "DSCF0452.jpg"
    assert path.exists()


def test_copies_exif_from_the_camera_jpeg(tmp_path: Path) -> None:
    """Regression: piexif.insert returns bytes only when given a filename. Handed
    raw bytes it needs an output buffer, and the earlier call silently lost all
    camera metadata."""
    source = camera_jpeg(tmp_path / "DSCF0452.JPG")

    path = write_export(tmp_path, "DSCF0452", rendered_jpeg(), source)

    exif = piexif.load(str(path))
    assert exif["0th"][piexif.ImageIFD.Make] == b"FUJIFILM"
    assert exif["0th"][piexif.ImageIFD.Model] == b"X-T50"
    assert exif["Exif"][piexif.ExifIFD.ISOSpeedRatings] == 400


def test_orientation_is_normalised(tmp_path: Path) -> None:
    """Exported pixels are already rotated; leaving orientation at 6 would make
    viewers rotate the image a second time."""
    source = camera_jpeg(tmp_path / "DSCF0452.JPG")

    path = write_export(tmp_path, "DSCF0452", rendered_jpeg(), source)

    assert piexif.load(str(path))["0th"][piexif.ImageIFD.Orientation] == 1


def test_stale_thumbnail_is_dropped(tmp_path: Path) -> None:
    source = camera_jpeg(tmp_path / "DSCF0452.JPG")

    path = write_export(tmp_path, "DSCF0452", rendered_jpeg(), source)

    assert not piexif.load(str(path))["thumbnail"]


def test_exported_pixels_are_the_rendered_ones_not_the_source(tmp_path: Path) -> None:
    source = camera_jpeg(tmp_path / "DSCF0452.JPG")

    path = write_export(tmp_path, "DSCF0452", rendered_jpeg(), source)

    with Image.open(path) as image:
        assert image.getpixel((60, 40))[0] > 150, "should be the light rendered frame"


def test_missing_source_jpeg_is_not_fatal(tmp_path: Path) -> None:
    path = write_export(tmp_path, "DSCF0452", rendered_jpeg(), tmp_path / "absent.JPG")

    assert path.exists()


def test_unreadable_exif_is_not_fatal(tmp_path: Path) -> None:
    broken = tmp_path / "DSCF0452.JPG"
    broken.write_bytes(b"not a jpeg at all")

    path = write_export(tmp_path, "DSCF0452", rendered_jpeg(), broken)

    assert path.exists()


def test_existing_export_is_never_overwritten_by_default(tmp_path: Path) -> None:
    first = write_export(tmp_path, "DSCF0452", rendered_jpeg())
    second = write_export(tmp_path, "DSCF0452", rendered_jpeg())

    assert first.name == "DSCF0452.jpg"
    assert second.name == "DSCF0452-1.jpg"
    assert first.exists() and second.exists()


def test_overwrite_replaces_in_place(tmp_path: Path) -> None:
    write_export(tmp_path, "DSCF0452", rendered_jpeg())
    again = write_export(tmp_path, "DSCF0452", rendered_jpeg(), overwrite=True)

    assert again.name == "DSCF0452.jpg"
    assert len(list((tmp_path / "Exported").glob("*.jpg"))) == 1


def test_empty_payload_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="empty"):
        write_export(tmp_path, "DSCF0452", b"")


def test_no_temp_files_are_left_behind(tmp_path: Path) -> None:
    write_export(tmp_path, "DSCF0452", rendered_jpeg())

    assert list((tmp_path / "Exported").glob("*.tmp")) == []
