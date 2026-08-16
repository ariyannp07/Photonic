"""Non-destructive edit and rating storage as XMP sidecars.

Same model darktable uses — the RAW is never touched, the state lives beside it
and can be reverted or deleted at any time — with two deliberate differences:

  * Sidecars are written under `.photonic/edits/`, never next to the RAW. A
    folder that has been opened in darktable already contains `IMG.RAF.xmp`
    files; writing there would destroy real edits.
  * Render parameters are stored as JSON inside a `photonic:` namespace rather
    than in darktable's format. darktable packs module settings into
    version-specific binary blobs, and a partial reimplementation would corrupt
    them silently.

Ratings are the exception: they go in the standard `xmp:Rating` field, so
anything else that reads XMP sees them as ratings rather than as opaque
Photonic data.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree

from pydantic import ValidationError

from .catalog import state_dir
from .schemas import MAX_RATING, Edit, PhotoFlag, Sidecar

logger = logging.getLogger(__name__)

PHOTONIC_NS = "https://photonic.local/ns/1.0/"
RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
X_NS = "adobe:ns:meta/"
XMP_NS = "http://ns.adobe.com/xap/1.0/"

_XMP_TEMPLATE = """<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="{x}" x:xmptk="Photonic 0.1">
 <rdf:RDF xmlns:rdf="{rdf}">
  <rdf:Description rdf:about=""
    xmlns:photonic="{photonic}"
    xmlns:xmp="{xmp}"
    photonic:version="{version}"
    photonic:sourceFile="{source}"
    photonic:flag="{flag}"
    xmp:Rating="{rating}"
    xmp:ModifyDate="{modified}">
   <photonic:params>{params}</photonic:params>
   <photonic:notes>{notes}</photonic:notes>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
"""


def edits_dir(folder: Path) -> Path:
    path = state_dir(folder) / "edits"
    path.mkdir(parents=True, exist_ok=True)
    return path


def sidecar_path(folder: Path, image_id: str) -> Path:
    return edits_dir(folder) / f"{image_id}.xmp"


def _escape(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def save_sidecar(
    folder: Path,
    image_id: str,
    sidecar: Sidecar,
    source_name: str = "",
) -> Path:
    """Write a photo's whole state atomically and return the path.

    Writes to a temporary file then renames, so a crash mid-write cannot leave a
    truncated sidecar that would read back as lost work.
    """
    payload = json.dumps(sidecar.edit.model_dump(mode="json"), separators=(",", ":"))
    document = _XMP_TEMPLATE.format(
        x=X_NS,
        rdf=RDF_NS,
        photonic=PHOTONIC_NS,
        xmp=XMP_NS,
        version=sidecar.edit.version,
        source=_escape(source_name or image_id),
        flag=sidecar.flag,
        rating=sidecar.rating,
        modified=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        params=_escape(payload),
        notes=_escape(sidecar.notes),
    )

    target = sidecar_path(folder, image_id)
    temporary = target.with_suffix(".xmp.tmp")
    temporary.write_text(document, encoding="utf-8")
    temporary.replace(target)
    return target


def load_sidecar(folder: Path, image_id: str) -> Sidecar:
    """Read a photo's state, or defaults when there is none.

    A corrupt or unreadable sidecar yields defaults and a warning rather than an
    exception: one bad file should not make the folder unopenable.
    """
    path = sidecar_path(folder, image_id)
    if not path.exists():
        return Sidecar()

    try:
        root = ElementTree.fromstring(path.read_text(encoding="utf-8"))
        description = root.find(f".//{{{RDF_NS}}}Description")

        edit = Edit()
        element = root.find(f".//{{{PHOTONIC_NS}}}params")
        if element is not None and element.text:
            edit = Edit.model_validate(json.loads(element.text))

        rating = 0
        flag: PhotoFlag = "none"
        if description is not None:
            raw_rating = description.get(f"{{{XMP_NS}}}Rating")
            if raw_rating is not None:
                rating = max(0, min(MAX_RATING, int(float(raw_rating))))
            raw_flag = description.get(f"{{{PHOTONIC_NS}}}flag")
            if raw_flag in ("none", "pick", "reject"):
                flag = raw_flag  # type: ignore[assignment]

        notes_element = root.find(f".//{{{PHOTONIC_NS}}}notes")
        notes = notes_element.text or "" if notes_element is not None else ""

        return Sidecar(edit=edit, rating=rating, flag=flag, notes=notes)
    except (
        ElementTree.ParseError,
        json.JSONDecodeError,
        ValidationError,
        ValueError,
        OSError,
    ) as exc:
        logger.warning("could not read sidecar %s (%s); using defaults", path.name, exc)
        return Sidecar()


def load_edit(folder: Path, image_id: str) -> Edit:
    return load_sidecar(folder, image_id).edit


def save_edit(folder: Path, image_id: str, edit: Edit, source_name: str = "") -> Path:
    """Update only the render parameters, preserving the rating and flag."""
    current = load_sidecar(folder, image_id)
    return save_sidecar(folder, image_id, current.model_copy(update={"edit": edit}), source_name)


def save_notes(folder: Path, image_id: str, notes: str, source_name: str = "") -> Sidecar:
    """Update the photo's notes, preserving the edit and rating."""
    current = load_sidecar(folder, image_id)
    updated = current.model_copy(update={"notes": notes[:4000]})
    save_sidecar(folder, image_id, updated, source_name)
    return updated


def save_rating(
    folder: Path,
    image_id: str,
    rating: int | None = None,
    flag: PhotoFlag | None = None,
    source_name: str = "",
) -> Sidecar:
    """Update the rating and/or flag, preserving the edit."""
    current = load_sidecar(folder, image_id)
    updates: dict[str, object] = {}
    if rating is not None:
        updates["rating"] = max(0, min(MAX_RATING, rating))
    if flag is not None:
        updates["flag"] = flag

    updated = current.model_copy(update=updates)
    save_sidecar(folder, image_id, updated, source_name)
    return updated


def delete_edit(folder: Path, image_id: str) -> bool:
    """Reset the render parameters, keeping the rating.

    Ratings represent selection decisions made across a whole shoot; resetting
    one photo's adjustments should not quietly discard that.
    """
    current = load_sidecar(folder, image_id)
    if not sidecar_path(folder, image_id).exists():
        return False

    if current.rating == 0 and current.flag == "none":
        sidecar_path(folder, image_id).unlink()
        return True

    save_sidecar(folder, image_id, current.model_copy(update={"edit": Edit()}))
    return True


def edited_ids(folder: Path) -> set[str]:
    return {path.stem for path in edits_dir(folder).glob("*.xmp")}


def load_all(folder: Path) -> dict[str, Sidecar]:
    """Every stored sidecar, for building the filmstrip in one pass."""
    return {
        path.stem: load_sidecar(folder, path.stem)
        for path in sorted(edits_dir(folder).glob("*.xmp"))
    }
