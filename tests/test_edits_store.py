from pathlib import Path
from xml.etree import ElementTree

from photonic.edits_store import (
    delete_edit,
    edited_ids,
    load_edit,
    save_edit,
    sidecar_path,
)
from photonic.schemas import Adjustments, Edit, GlobalParams, Mask, RadialGeom


def test_missing_sidecar_yields_default_edit(tmp_path: Path) -> None:
    edit = load_edit(tmp_path, "DSCF0452")

    assert edit == Edit()
    assert edit.globals.exposure == 0.0


def test_round_trips_globals_and_masks(tmp_path: Path) -> None:
    original = Edit(
        globals=GlobalParams(exposure=0.75, temperature=12.0, vibrance=30.0),
        masks=[
            Mask(
                id="m1",
                name="Face",
                geometry=RadialGeom(cx=0.4, cy=0.3, rx=0.2, ry=0.25),
                adjustments=Adjustments(exposure=0.5, clarity=15.0),
            )
        ],
    )

    save_edit(tmp_path, "DSCF0452", original)

    assert load_edit(tmp_path, "DSCF0452") == original


def test_sidecar_is_valid_xmp(tmp_path: Path) -> None:
    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=1.0)))

    text = sidecar_path(tmp_path, "DSCF0452").read_text(encoding="utf-8")
    body = text[text.index("<x:xmpmeta") : text.index("</x:xmpmeta>") + len("</x:xmpmeta>")]

    root = ElementTree.fromstring(body)
    assert root.tag.endswith("xmpmeta")
    assert text.startswith("<?xpacket begin=")
    assert text.rstrip().endswith("<?xpacket end=\"w\"?>")


def test_never_writes_beside_the_raw_file(tmp_path: Path) -> None:
    """darktable's sidecars live next to the RAW; Photonic must not go near them."""
    darktable_sidecar = tmp_path / "DSCF0452.RAF.xmp"
    darktable_sidecar.write_text("<original darktable content/>", encoding="utf-8")

    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=2.0)))

    assert darktable_sidecar.read_text(encoding="utf-8") == "<original darktable content/>"
    assert sidecar_path(tmp_path, "DSCF0452").parent == tmp_path / ".photonic" / "edits"


def test_corrupt_sidecar_falls_back_to_defaults(tmp_path: Path) -> None:
    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=1.0)))
    sidecar_path(tmp_path, "DSCF0452").write_text("not xml at all", encoding="utf-8")

    assert load_edit(tmp_path, "DSCF0452") == Edit()


def test_out_of_range_values_in_sidecar_fall_back_to_defaults(tmp_path: Path) -> None:
    path = sidecar_path(tmp_path, "DSCF0452")
    path.write_text(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/">'
        '<photonic:params xmlns:photonic="https://photonic.local/ns/1.0/">'
        '{"globals": {"exposure": 9999}}'
        "</photonic:params></x:xmpmeta>",
        encoding="utf-8",
    )

    assert load_edit(tmp_path, "DSCF0452") == Edit()


def test_saving_twice_leaves_no_temp_file(tmp_path: Path) -> None:
    save_edit(tmp_path, "DSCF0452", Edit())
    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=1.0)))

    leftovers = list((tmp_path / ".photonic" / "edits").glob("*.tmp"))
    assert leftovers == []
    assert load_edit(tmp_path, "DSCF0452").globals.exposure == 1.0


def test_delete_reverts_to_default(tmp_path: Path) -> None:
    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=1.0)))

    assert delete_edit(tmp_path, "DSCF0452") is True
    assert load_edit(tmp_path, "DSCF0452") == Edit()
    assert delete_edit(tmp_path, "DSCF0452") is False


def test_edited_ids_lists_stored_edits(tmp_path: Path) -> None:
    save_edit(tmp_path, "DSCF0452", Edit())
    save_edit(tmp_path, "DSCF0455", Edit())

    assert edited_ids(tmp_path) == {"DSCF0452", "DSCF0455"}
