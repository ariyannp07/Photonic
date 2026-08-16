"""Rotation, and the promise that adding it costs nobody their existing work.

Every sidecar in a folder edited before rotation existed lacks the field. If
those failed to validate, opening the folder would silently reset every photo
to neutral — the worst possible outcome for a non-destructive editor.
"""

from __future__ import annotations

import json

import pytest

from photonic.edits_store import load_sidecar, save_edit, save_rating, save_sidecar
from photonic.schemas import Crop, Edit, GlobalParams, Sidecar


def test_crop_defaults_to_no_rotation() -> None:
    assert Crop().turns == 0


@pytest.mark.parametrize(
    ("given", "expected"),
    [(0, 0), (1, 1), (3, 3), (4, 0), (5, 1), (-1, 3), (-4, 0), (8, 0)],
)
def test_turns_wrap_rather_than_fail(given: int, expected: int) -> None:
    # A UI that rotates right four times sends 4, and a left turn from zero
    # sends -1. Both are ordinary, not errors.
    assert Crop(turns=given).turns == expected


def test_turns_survive_a_round_trip(tmp_path) -> None:
    edit = Edit(crop=Crop(x=0.1, y=0.2, w=0.5, h=0.4, angle=1.5, turns=3))
    save_edit(tmp_path, "DSCF0001", edit)

    loaded = load_sidecar(tmp_path, "DSCF0001").edit
    assert loaded.crop.turns == 3
    assert loaded.crop.angle == pytest.approx(1.5)
    assert loaded.crop.w == pytest.approx(0.5)


def test_a_sidecar_written_before_rotation_still_loads(tmp_path) -> None:
    """The whole point of the default: old work opens unchanged."""
    legacy = {
        "version": 1,
        "source": "raw",
        "globals": GlobalParams(exposure=0.8, contrast=15).model_dump(mode="json"),
        "masks": [],
        # No "turns" key — this is the shape Photonic wrote until now.
        "crop": {"x": 0.05, "y": 0.05, "w": 0.9, "h": 0.9, "angle": 0.0},
        "recipe": "golden-hour",
    }

    edit = Edit.model_validate(json.loads(json.dumps(legacy)))

    assert edit.crop.turns == 0
    assert edit.crop.w == pytest.approx(0.9)
    assert edit.globals.exposure == pytest.approx(0.8)
    assert edit.globals.contrast == pytest.approx(15)
    assert edit.recipe == "golden-hour"


def test_rotating_does_not_disturb_rating_notes_or_adjustments(tmp_path) -> None:
    save_sidecar(
        tmp_path,
        "DSCF0002",
        Sidecar(
            edit=Edit(globals=GlobalParams(exposure=1.2, vibrance=30)),
            rating=4,
            flag="pick",
            notes="dinner on the Bosphorus, keep it warm",
        ),
    )

    before = load_sidecar(tmp_path, "DSCF0002")
    save_edit(tmp_path, "DSCF0002", before.edit.model_copy(update={"crop": Crop(turns=1)}))

    after = load_sidecar(tmp_path, "DSCF0002")
    assert after.edit.crop.turns == 1
    assert after.rating == 4
    assert after.flag == "pick"
    assert after.notes == "dinner on the Bosphorus, keep it warm"
    assert after.edit.globals.exposure == pytest.approx(1.2)
    assert after.edit.globals.vibrance == pytest.approx(30)


def test_rating_a_rotated_photo_keeps_the_rotation(tmp_path) -> None:
    save_edit(tmp_path, "DSCF0003", Edit(crop=Crop(turns=2)))
    save_rating(tmp_path, "DSCF0003", rating=5)

    loaded = load_sidecar(tmp_path, "DSCF0003")
    assert loaded.edit.crop.turns == 2
    assert loaded.rating == 5
