import json

import pytest

from photonic.schemas import Edit, GlobalParams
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

    assert len(parse_result(result_json({}, masks=masks)).masks) <= 2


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
