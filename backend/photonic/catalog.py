"""Photo folder scanning.

Pairs each RAW file with its camera JPEG (Fujifilm shoots RAF+JPG together) so
the UI can show the out-of-camera rendering as a reference alongside the edit.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

RAW_SUFFIXES = frozenset({".raf", ".cr2", ".cr3", ".nef", ".arw", ".dng", ".orf", ".rw2"})
JPEG_SUFFIXES = frozenset({".jpg", ".jpeg"})

# Photonic's own state lives here; darktable's sidecars sit beside the RAW files
# and are never read or written.
STATE_DIRNAME = ".photonic"
EXPORT_DIRNAME = "Exported"


@dataclass(frozen=True)
class ImageEntry:
    """One photo: a RAW file, optionally with its camera JPEG counterpart.

    `id` is the filename stem, which is stable and URL-safe for Fuji/Canon/Nikon
    naming. Collisions across subfolders are avoided by scanning one folder only.
    """

    id: str
    raw_path: Path | None
    jpeg_path: Path | None

    @property
    def primary_path(self) -> Path:
        """The file to decode. RAW wins when both are present."""
        path = self.raw_path or self.jpeg_path
        if path is None:  # pragma: no cover - constructor forbids this
            raise ValueError(f"image {self.id} has no backing file")
        return path

    @property
    def has_raw(self) -> bool:
        return self.raw_path is not None


class CatalogError(Exception):
    """Raised when a folder cannot be used as a catalog."""


def scan_folder(folder: Path) -> list[ImageEntry]:
    """Return every image in `folder`, sorted by filename.

    Non-recursive by design: the workflow is one shoot folder at a time, and
    recursing would make stem-based IDs ambiguous.
    """
    if not folder.exists():
        raise CatalogError(f"folder does not exist: {folder}")
    if not folder.is_dir():
        raise CatalogError(f"not a directory: {folder}")

    raws: dict[str, Path] = {}
    jpegs: dict[str, Path] = {}

    for path in folder.iterdir():
        if not path.is_file() or path.name.startswith("."):
            continue
        suffix = path.suffix.lower()
        if suffix in RAW_SUFFIXES:
            raws[path.stem] = path
        elif suffix in JPEG_SUFFIXES:
            jpegs[path.stem] = path

    entries = [
        ImageEntry(id=stem, raw_path=raws.get(stem), jpeg_path=jpegs.get(stem))
        for stem in sorted(raws.keys() | jpegs.keys())
    ]
    return entries


def state_dir(folder: Path) -> Path:
    """Photonic's state directory for a photo folder, created on demand."""
    path = folder / STATE_DIRNAME
    path.mkdir(parents=True, exist_ok=True)
    return path


_SAFE_SUBFOLDER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$")


class UnsafeDestination(Exception):
    """Raised when an export destination would escape the photo folder."""


# One level of nesting, so a run can be filed by rating — "Exported/5 stars" —
# without opening the door to an arbitrary path.
MAX_DESTINATION_DEPTH = 2


def export_dir(folder: Path, name: str | None = None) -> Path:
    """The export destination, created on demand.

    `name` is at most two directory names under the photo folder. Each segment
    is validated rather than merely joined, and the result is checked to be
    inside the folder after resolution, so neither a crafted value nor a
    symlink can write somewhere else.
    """
    # Blank (or whitespace-only) means "wherever exports normally go".
    raw = (name or "").strip()
    chosen = raw.rstrip("/") if raw else EXPORT_DIRNAME

    # Empty segments are *not* discarded. Dropping them would turn "/absolute"
    # into the relative folder "absolute" — quietly accepting a path that was
    # asking to be refused.
    segments = chosen.split("/")
    if not chosen or len(segments) > MAX_DESTINATION_DEPTH or any(not s for s in segments):
        raise UnsafeDestination(f"invalid export folder name: {chosen!r}")
    for segment in segments:
        # The pattern requires an alphanumeric first character, which is also
        # what rules out "." and ".." without needing a special case.
        if not _SAFE_SUBFOLDER.match(segment):
            raise UnsafeDestination(f"invalid export folder name: {segment!r}")

    root = folder.resolve()
    path = folder.joinpath(*segments)
    # Resolve the deepest existing ancestor: the leaf may not exist yet, and on
    # macOS resolve() of a missing path still normalises the parts above it.
    if root not in path.resolve().parents:
        raise UnsafeDestination(f"export folder must sit inside {folder}")

    path.mkdir(parents=True, exist_ok=True)
    return path
