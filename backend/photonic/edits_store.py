"""Non-destructive edit storage as XMP sidecars.

Same model darktable uses — the RAW is never touched, the edit lives beside it
and can be reverted or deleted at any time — with two deliberate differences:

  * Sidecars are written under `.photonic/edits/`, never next to the RAW. A
    folder that has been opened in darktable already contains `IMG.RAF.xmp`
    files; writing there would destroy real edits.
  * Parameters are stored as JSON inside a `photonic:` namespace rather than in
    darktable's format. darktable packs module settings into version-specific
    binary blobs, and a partial reimplementation would corrupt them silently.

The result is valid XMP that any XMP reader can parse, that round-trips
losslessly, and that cannot collide with another editor's state.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree

from pydantic import ValidationError

from .catalog import state_dir
from .schemas import Edit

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
    xmp:ModifyDate="{modified}">
   <photonic:params>{params}</photonic:params>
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


def save_edit(folder: Path, image_id: str, edit: Edit, source_name: str = "") -> Path:
    """Write `edit` to its sidecar atomically and return the path.

    Writes to a temporary file then renames, so a crash mid-write cannot leave a
    truncated sidecar that would read back as a lost edit.
    """
    payload = json.dumps(edit.model_dump(mode="json"), separators=(",", ":"))
    document = _XMP_TEMPLATE.format(
        x=X_NS,
        rdf=RDF_NS,
        photonic=PHOTONIC_NS,
        xmp=XMP_NS,
        version=edit.version,
        source=_escape(source_name or image_id),
        modified=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        params=_escape(payload),
    )

    target = sidecar_path(folder, image_id)
    temporary = target.with_suffix(".xmp.tmp")
    temporary.write_text(document, encoding="utf-8")
    temporary.replace(target)
    return target


def load_edit(folder: Path, image_id: str) -> Edit:
    """Read an image's edit, or a default edit when there is none.

    A corrupt or unreadable sidecar yields a default edit and a warning rather
    than an exception: one bad file should not make the folder unopenable.
    """
    path = sidecar_path(folder, image_id)
    if not path.exists():
        return Edit()

    try:
        root = ElementTree.fromstring(path.read_text(encoding="utf-8"))
        element = root.find(f".//{{{PHOTONIC_NS}}}params")
        if element is None or not element.text:
            logger.warning("sidecar %s has no photonic:params; using defaults", path.name)
            return Edit()
        return Edit.model_validate(json.loads(element.text))
    except (ElementTree.ParseError, json.JSONDecodeError, ValidationError, OSError) as exc:
        logger.warning("could not read sidecar %s (%s); using defaults", path.name, exc)
        return Edit()


def delete_edit(folder: Path, image_id: str) -> bool:
    """Remove an image's edit, reverting it to the unmodified RAW."""
    path = sidecar_path(folder, image_id)
    if not path.exists():
        return False
    path.unlink()
    return True


def edited_ids(folder: Path) -> set[str]:
    """IDs that have a stored edit, for the filmstrip's edited badge."""
    return {path.stem for path in edits_dir(folder).glob("*.xmp")}
