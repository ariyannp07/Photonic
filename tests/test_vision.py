import json

import pytest

from photonic.schemas import (
    MAX_MASKS,
    Adjustments,
    Edit,
    GlobalParams,
    LinearGeom,
    Mask,
    RadialGeom,
)
from photonic.vision import VisionError, apply_suggestion, parse_result


def result_json(changes: dict, explanation: str = "ok", masks: list | None = None) -> str:
    payload = {"changes": changes, "explanation": explanation}
    if masks is not None:
        payload["masks"] = masks
    return json.dumps(payload)


def test_parses_a_clean_response() -> None:
    suggestion = parse_result(result_json({"exposure": 0.6, "shadows": 45}, "brighter"))

    assert suggestion.changes["exposure"] == 0.6
    assert suggestion.changes["shadows"] == 45.0
    assert suggestion.explanation == "brighter"


def test_clamps_out_of_range_values() -> None:
    """The model has been observed reading exposure as a percentage, returning
    15 when the slider tops out at 5 EV. Clamping keeps that survivable."""
    suggestion = parse_result(result_json({"exposure": 15.0, "shadows": 400.0}))

    assert suggestion.changes["exposure"] == 5.0
    assert suggestion.changes["shadows"] == 100.0


def test_clamps_negative_out_of_range_values() -> None:
    suggestion = parse_result(result_json({"exposure": -99.0, "denoise": -20.0}))

    assert suggestion.changes["exposure"] == -5.0
    assert suggestion.changes["denoise"] == 0.0


def test_drops_unknown_parameters() -> None:
    suggestion = parse_result(result_json({"exposure": 0.5, "make_it_pop": 99, "rm": "-rf"}))

    assert set(suggestion.changes) == {"exposure"}


def test_drops_non_numeric_values() -> None:
    suggestion = parse_result(result_json({"exposure": "a lot", "shadows": None, "tint": 5}))

    assert set(suggestion.changes) == {"tint"}


def test_tolerates_markdown_fences() -> None:
    fenced = "```json\n" + result_json({"exposure": 0.4}) + "\n```"

    assert parse_result(fenced).changes["exposure"] == 0.4


def test_tolerates_prose_around_the_object() -> None:
    noisy = "Sure! Here you go:\n" + result_json({"exposure": 0.4}) + "\nHope that helps."

    assert parse_result(noisy).changes["exposure"] == 0.4


def test_rejects_output_with_no_json() -> None:
    with pytest.raises(VisionError, match="did not return"):
        parse_result("I cannot help with that.")


def test_rejects_malformed_json() -> None:
    with pytest.raises(VisionError):
        parse_result('{"changes": {"exposure": }}')


def test_missing_changes_key_yields_no_changes() -> None:
    suggestion = parse_result('{"explanation": "nothing to do"}')

    assert suggestion.changes == {}
    assert suggestion.explanation == "nothing to do"


def test_explanation_is_truncated() -> None:
    suggestion = parse_result(result_json({"exposure": 0.1}, "x" * 2000))

    assert len(suggestion.explanation) <= 400


def test_parses_a_proposed_mask() -> None:
    masks = [
        {
            "kind": "linear",
            "name": "Sky",
            "x": 0.5,
            "y": 0.3,
            "angle": 0.0,
            "width": 0.4,
            "adjustments": {"exposure": -0.5, "saturation": 20},
        }
    ]
    suggestion = parse_result(result_json({}, "darkened the sky", masks=masks))

    assert len(suggestion.masks) == 1
    assert suggestion.masks[0].geometry.kind == "linear"
    assert suggestion.masks[0].adjustments.exposure == -0.5


def test_invalid_masks_are_dropped_not_fatal() -> None:
    masks = [{"kind": "teleport", "adjustments": {}}, {"kind": "radial", "adjustments": {}}]

    suggestion = parse_result(result_json({"exposure": 0.2}, masks=masks))

    assert len(suggestion.masks) == 1
    assert suggestion.changes["exposure"] == 0.2


def test_mask_count_is_capped() -> None:
    masks = [{"kind": "radial", "adjustments": {}} for _ in range(10)]

    assert len(parse_result(result_json({}, masks=masks)).masks) <= 4


# ------------------------------------------------- editing existing masks


def existing_edit() -> Edit:
    """A photo that already has two masks, as a real conversation would."""
    return Edit(
        masks=[
            Mask(
                id="m-face",
                name="Her face",
                geometry=RadialGeom(cx=0.4, cy=0.4, rx=0.2, ry=0.25),
                adjustments=Adjustments(exposure=0.3),
                note="keep luminous",
            ),
            Mask(
                id="m-sky",
                name="Sky",
                geometry=LinearGeom(x=0.5, y=0.3, angle=0.0, width=0.4),
                adjustments=Adjustments(exposure=-0.2),
            ),
        ]
    )


def test_updates_an_existing_mask_instead_of_stacking_a_new_one() -> None:
    """"warmer still" must reach the mask already on her face."""
    ops = [{"op": "update", "id": "m-face", "adjustments": {"temperature": 20}}]
    suggestion = parse_result(result_json({}, masks=ops))

    updated = apply_suggestion(existing_edit(), suggestion)

    assert len(updated.masks) == 2, "should not have added a mask"
    face = next(m for m in updated.masks if m.id == "m-face")
    assert face.adjustments.temperature == 20
    assert face.adjustments.exposure == 0.3, "untouched settings must survive"


def test_update_can_rewrite_a_masks_note() -> None:
    ops = [{"op": "update", "id": "m-face", "note": "cooler than the venue"}]

    updated = apply_suggestion(existing_edit(), parse_result(result_json({}, masks=ops)))

    assert next(m for m in updated.masks if m.id == "m-face").note == "cooler than the venue"


def test_deletes_a_mask() -> None:
    ops = [{"op": "delete", "id": "m-sky"}]

    updated = apply_suggestion(existing_edit(), parse_result(result_json({}, masks=ops)))

    assert [m.id for m in updated.masks] == ["m-face"]


def test_operations_on_unknown_masks_are_ignored() -> None:
    ops = [{"op": "update", "id": "not-a-mask", "adjustments": {"exposure": 3}}]

    updated = apply_suggestion(existing_edit(), parse_result(result_json({}, masks=ops)))

    assert updated.masks == existing_edit().masks


def test_create_update_and_delete_in_one_reply() -> None:
    ops = [
        {"op": "delete", "id": "m-sky"},
        {"op": "update", "id": "m-face", "adjustments": {"exposure": 0.6}},
        {"op": "create", "kind": "full", "name": "Lamps",
         "range": {"low": 0.6, "high": 1.0, "softness": 0.2},
         "adjustments": {"temperature": 18}},
    ]

    updated = apply_suggestion(existing_edit(), parse_result(result_json({}, masks=ops)))

    assert [m.name for m in updated.masks] == ["Her face", "Lamps"]
    assert next(m for m in updated.masks if m.name == "Her face").adjustments.exposure == 0.6


def test_brightness_masks_are_supported() -> None:
    ops = [{"op": "create", "kind": "full", "name": "Lamps",
            "range": {"low": 0.7, "high": 1.0, "softness": 0.2},
            "adjustments": {"temperature": 15}}]

    suggestion = parse_result(result_json({}, masks=ops))

    assert suggestion.masks[0].geometry.kind == "full"
    assert suggestion.masks[0].luma_range is not None
    assert suggestion.masks[0].luma_range.low == 0.7


def test_a_brightness_mask_without_a_range_still_gets_one() -> None:
    """Otherwise it is a global adjustment wearing a mask costume."""
    ops = [{"op": "create", "kind": "full", "adjustments": {"temperature": 10}}]

    suggestion = parse_result(result_json({}, masks=ops))

    assert suggestion.masks[0].luma_range is not None


def test_creating_beyond_the_mask_limit_is_dropped() -> None:
    full = Edit(
        masks=[
            Mask(id=f"m{i}", geometry=RadialGeom(), adjustments=Adjustments(exposure=0.1))
            for i in range(MAX_MASKS)
        ]
    )
    ops = [{"op": "create", "kind": "radial", "adjustments": {"exposure": 0.5}}]

    updated = apply_suggestion(full, parse_result(result_json({}, masks=ops)))

    assert len(updated.masks) == MAX_MASKS


# --------------------------------------------------------------------- notes


def test_notes_are_parsed() -> None:
    payload = json.dumps({"changes": {}, "explanation": "ok", "notes": "dusk, keep it cool"})

    assert parse_result(payload).notes == "dusk, keep it cool"


def test_absent_notes_mean_leave_them_alone() -> None:
    """None and empty-string must differ: one keeps existing notes, the other
    deliberately clears them."""
    assert parse_result(result_json({"exposure": 0.2})).notes is None


def test_notes_are_truncated() -> None:
    payload = json.dumps({"changes": {}, "explanation": "x", "notes": "y" * 9000})

    assert len(parse_result(payload).notes or "") <= 4000


def test_apply_suggestion_returns_a_new_edit() -> None:
    original = Edit(globals=GlobalParams(exposure=0.1, vibrance=5.0))
    suggestion = parse_result(result_json({"exposure": 0.8}))

    updated = apply_suggestion(original, suggestion)

    assert updated.globals.exposure == 0.8
    assert updated.globals.vibrance == 5.0, "untouched parameters must survive"
    assert original.globals.exposure == 0.1, "the original must not be mutated"


def test_apply_suggestion_appends_masks() -> None:
    original = Edit()
    masks = [{"kind": "radial", "cx": 0.4, "cy": 0.4, "adjustments": {"exposure": 0.4}}]
    suggestion = parse_result(result_json({}, masks=masks))

    updated = apply_suggestion(original, suggestion)

    assert len(updated.masks) == 1
    assert len(original.masks) == 0
