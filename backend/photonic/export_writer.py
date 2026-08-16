"""Writing exported JPEGs to disk with metadata preserved.

The browser encodes the JPEG (it holds the rendered pixels), so this module's
job is metadata and safe placement: copy EXIF across from the camera JPEG, and
never overwrite an existing export silently.
"""

from __future__ import annotations

import io
import logging
from pathlib import Path

import piexif

from .catalog import export_dir

logger = logging.getLogger(__name__)


def _exif_without_thumbnail(source: Path) -> bytes | None:
    """EXIF from the camera JPEG, with the embedded thumbnail dropped.

    The thumbnail is stale the moment the photo is edited, and piexif refuses to
    dump oversized thumbnails — removing it avoids both problems.
    """
    try:
        exif = piexif.load(str(source))
    except (piexif.InvalidImageDataError, ValueError, OSError) as exc:
        logger.warning("no usable EXIF in %s (%s)", source.name, exc)
        return None

    exif["thumbnail"] = None
    exif["1st"] = {}

    # The exported pixels are already rotated, so a non-identity orientation tag
    # would make viewers rotate the image a second time.
    if piexif.ImageIFD.Orientation in exif.get("0th", {}):
        exif["0th"][piexif.ImageIFD.Orientation] = 1

    try:
        return piexif.dump(exif)
    except (ValueError, OverflowError) as exc:
        logger.warning("could not re-encode EXIF from %s (%s)", source.name, exc)
        return None


def _unique_path(directory: Path, stem: str, suffix: str = ".jpg") -> Path:
    """A path that does not exist yet, suffixing -1, -2, ... as needed."""
    candidate = directory / f"{stem}{suffix}"
    counter = 1
    while candidate.exists():
        candidate = directory / f"{stem}-{counter}{suffix}"
        counter += 1
    return candidate


def write_export(
    folder: Path,
    image_id: str,
    jpeg_bytes: bytes,
    source_jpeg: Path | None = None,
    overwrite: bool = False,
    destination: str | None = None,
) -> Path:
    """Write `jpeg_bytes` into an export directory inside the photo folder.

    With `overwrite=False` an existing file is kept and a numbered variant is
    written instead, so re-exporting never destroys an earlier result.
    """
    if not jpeg_bytes:
        raise ValueError("refusing to write an empty export")

    directory = export_dir(folder, destination)
    target = directory / f"{image_id}.jpg" if overwrite else _unique_path(directory, image_id)

    payload = jpeg_bytes
    if source_jpeg is not None and source_jpeg.exists():
        exif_bytes = _exif_without_thumbnail(source_jpeg)
        if exif_bytes is not None:
            try:
                # piexif.insert only returns bytes when handed a filename; given
                # raw bytes it needs somewhere to write, so it gets a buffer.
                buffer = io.BytesIO()
                piexif.insert(exif_bytes, jpeg_bytes, buffer)
                payload = buffer.getvalue()
            except (ValueError, piexif.InvalidImageDataError) as exc:
                logger.warning("could not attach EXIF to %s (%s)", image_id, exc)

    temporary = target.with_suffix(".jpg.tmp")
    temporary.write_bytes(payload)
    temporary.replace(target)
    logger.info("exported %s (%.1f MB)", target.name, len(payload) / 1e6)
    return target
