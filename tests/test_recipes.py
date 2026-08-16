import math
from pathlib import Path

import pytest

from photonic.recipes import (
    BUILTIN_RECIPES,
    builtin_by_id,
    delete_user_recipe,
    list_recipes,
    match_exposure,
    save_user_recipe,
)
from photonic.schemas import GlobalParams, Recipe


def test_identical_brightness_needs_no_correction() -> None:
    assert match_exposure(0.18, 0.18, base_exposure=0.5) == pytest.approx(0.5)


def test_darker_target_is_brightened() -> None:
    """A target half as bright needs +1 EV to match the source."""
    assert match_exposure(0.18, 0.09, base_exposure=0.0) == pytest.approx(1.0)


def test_brighter_target_is_pulled_down() -> None:
    assert match_exposure(0.18, 0.36, base_exposure=0.0) == pytest.approx(-1.0)


def test_correction_stacks_on_the_recipe_exposure() -> None:
    assert match_exposure(0.18, 0.09, base_exposure=0.4) == pytest.approx(1.4)


def test_correction_is_clamped_so_one_odd_frame_cannot_blow_out() -> None:
    assert match_exposure(0.9, 0.001, base_exposure=0.0) == pytest.approx(2.0)
    assert match_exposure(0.001, 0.9, base_exposure=0.0) == pytest.approx(-2.0)


def test_result_stays_inside_the_slider_range() -> None:
    assert match_exposure(0.18, 0.02, base_exposure=4.5) == pytest.approx(5.0)


def test_zero_or_negative_luminance_is_survivable() -> None:
    """Pure black frames must not produce log(0) or a crash."""
    assert math.isfinite(match_exposure(0.0, 0.18, base_exposure=0.0))
    assert math.isfinite(match_exposure(0.18, 0.0, base_exposure=0.0))


def test_builtin_recipes_are_valid_and_unique() -> None:
    ids = [recipe.id for recipe in BUILTIN_RECIPES]

    assert len(ids) == len(set(ids))
    assert all(recipe.builtin for recipe in BUILTIN_RECIPES)
    assert all(isinstance(recipe.globals, GlobalParams) for recipe in BUILTIN_RECIPES)


def test_builtin_lookup(tmp_path: Path) -> None:
    assert builtin_by_id("airy-warm") is not None
    assert builtin_by_id("does-not-exist") is None


def test_user_recipes_round_trip(tmp_path: Path) -> None:
    recipe = Recipe(
        id="my-look",
        name="My Look",
        globals=GlobalParams(exposure=0.3, vibrance=20.0),
    )

    save_user_recipe(tmp_path, recipe)
    loaded = {item.id: item for item in list_recipes(tmp_path)}

    assert loaded["my-look"].name == "My Look"
    assert loaded["my-look"].globals.vibrance == 20.0
    assert loaded["my-look"].builtin is False


def test_user_recipes_are_listed_alongside_builtins(tmp_path: Path) -> None:
    save_user_recipe(tmp_path, Recipe(id="mine", name="Mine", globals=GlobalParams()))

    ids = {recipe.id for recipe in list_recipes(tmp_path)}

    assert "mine" in ids
    assert "airy-warm" in ids


def test_deleting_a_user_recipe(tmp_path: Path) -> None:
    save_user_recipe(tmp_path, Recipe(id="mine", name="Mine", globals=GlobalParams()))

    assert delete_user_recipe(tmp_path, "mine") is True
    assert "mine" not in {recipe.id for recipe in list_recipes(tmp_path)}


def test_builtin_recipes_cannot_be_deleted(tmp_path: Path) -> None:
    assert delete_user_recipe(tmp_path, "airy-warm") is False
    assert "airy-warm" in {recipe.id for recipe in list_recipes(tmp_path)}
