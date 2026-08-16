"""Guards on how recipes are built.

The first version of the recipe set produced haze: every look leaned on a large
shadow lift plus a highlight pull, which flattened contrast, and the colour
grading was set so weakly it was invisible. The result was eight recipes that
all looked like the same fogged image.

These tests encode what went wrong so it cannot come back silently.
"""

from photonic.recipes import BUILTIN_RECIPES
from photonic.schemas import HSL_BANDS

# Above this, a shadow lift stops opening detail and starts washing the frame.
MAX_SHADOW_LIFT = 20.0
# The base curve already places the image where the camera does, so a recipe
# needs no more than a nudge of exposure.
MAX_EXPOSURE = 0.5


def looks(recipe):
    """Recipes that are supposed to have a colour identity (all but Neutral)."""
    return recipe.id != "neutral-true"


def grade_zones(recipe):
    return (
        recipe.globals.grade_shadows,
        recipe.globals.grade_midtones,
        recipe.globals.grade_highlights,
    )


def test_no_recipe_leans_on_a_big_shadow_lift() -> None:
    for recipe in BUILTIN_RECIPES:
        assert recipe.globals.shadows <= MAX_SHADOW_LIFT, (
            f"{recipe.name} lifts shadows by {recipe.globals.shadows}; "
            "large lifts flatten the frame into haze"
        )


def test_no_recipe_leans_on_exposure() -> None:
    for recipe in BUILTIN_RECIPES:
        assert abs(recipe.globals.exposure) <= MAX_EXPOSURE, (
            f"{recipe.name} moves exposure by {recipe.globals.exposure} EV; "
            "a recipe is a look, not a brightness correction"
        )


def test_every_look_actually_grades_colour() -> None:
    for recipe in filter(looks, BUILTIN_RECIPES):
        strength = sum(zone.sat for zone in grade_zones(recipe))
        assert strength >= 20.0, (
            f"{recipe.name} has almost no colour grading (total strength {strength}); "
            "without it the recipe is just a tone adjustment"
        )


def test_every_look_shapes_colour_bands() -> None:
    for recipe in filter(looks, BUILTIN_RECIPES):
        touched = [
            band
            for band in HSL_BANDS
            if any(
                value != 0
                for value in recipe.globals.hsl[band].model_dump().values()
            )
        ]
        assert len(touched) >= 3, (
            f"{recipe.name} only shapes {len(touched)} colour band(s); "
            "a distinct look needs the colour mixer, not just global saturation"
        )


def test_looks_separate_warm_from_cool_across_the_tonal_range() -> None:
    """The thing that makes a look read as a look: highlights and shadows
    pulling toward different parts of the colour wheel."""
    for recipe in filter(looks, BUILTIN_RECIPES):
        shadows = recipe.globals.grade_shadows
        highlights = recipe.globals.grade_highlights
        if shadows.sat == 0 or highlights.sat == 0:
            continue

        separation = abs(shadows.hue - highlights.hue)
        separation = min(separation, 360 - separation)
        assert separation >= 60, (
            f"{recipe.name} grades shadows and highlights to nearly the same hue "
            f"({shadows.hue} vs {highlights.hue}); that is a colour cast, not a split tone"
        )


def test_most_looks_carry_a_local_adjustment() -> None:
    with_masks = [r for r in BUILTIN_RECIPES if r.masks]

    assert len(with_masks) >= 5, (
        "recipes should mostly do some local work; global sliders alone cannot "
        "warm the lamps without warming the whole frame"
    )


def test_recipe_masks_are_transferable_kinds_only() -> None:
    """A recipe mask must mean the same thing in any photo. Tonal ranges and
    edge gradients qualify; a hand-placed oval does not."""
    for recipe in BUILTIN_RECIPES:
        for mask in recipe.masks:
            assert mask.geometry.kind in {"full", "linear"}, (
                f"{recipe.name} carries a {mask.geometry.kind} mask, which is tied "
                "to one composition and will land somewhere arbitrary elsewhere"
            )
            assert mask.origin == "recipe"


def test_whole_frame_masks_always_carry_a_range() -> None:
    """A full-frame mask with no luminance range is just a global adjustment
    wearing a costume."""
    for recipe in BUILTIN_RECIPES:
        for mask in recipe.masks:
            if mask.geometry.kind == "full":
                assert mask.luma_range is not None, f"{recipe.name}/{mask.name}"
                assert mask.luma_range.low < mask.luma_range.high


def test_recipe_masks_actually_adjust_something() -> None:
    for recipe in BUILTIN_RECIPES:
        for mask in recipe.masks:
            values = mask.adjustments.model_dump().values()
            assert any(value != 0 for value in values), (
                f"{recipe.name}/{mask.name} has no adjustments and does nothing"
            )


def test_looks_are_distinguishable_from_each_other() -> None:
    """Two recipes that grade to the same hues at the same strength are the
    same recipe with different names."""
    signatures = {
        recipe.id: (
            round(recipe.globals.grade_shadows.hue / 30),
            round(recipe.globals.grade_highlights.hue / 30),
            round(recipe.globals.saturation / 15),
            round(recipe.globals.contrast / 12),
            round(recipe.globals.blacks / 12),
            round(recipe.globals.temperature / 12),
            round(recipe.globals.highlights / 20),
        )
        for recipe in BUILTIN_RECIPES
    }

    assert len(set(signatures.values())) == len(signatures), (
        f"recipes collide: {signatures}"
    )
