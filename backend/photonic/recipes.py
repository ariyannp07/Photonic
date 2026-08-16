"""Named looks, and the maths for carrying one look across many photos.

Recipes store whole-image parameters only. Masks are tied to a specific
composition, so copying them between frames does more harm than good.

The built-in set is tuned toward bright, warm, crisp renderings rather than the
dark and moody defaults most RAW presets ship with.
"""

from __future__ import annotations

import json
import logging
import math
import re
from pathlib import Path

from pydantic import ValidationError

from .catalog import state_dir
from .schemas import RANGES, CurvePoint, GlobalParams, GradeZone, HSLBand, Recipe

logger = logging.getLogger(__name__)

# A single frame that is wildly darker than the reference should not be pushed
# several stops; beyond this the shot is different enough to deserve attention.
MAX_EXPOSURE_CORRECTION = 2.0

# Guards log2 against zero and negative medians from black frames.
_LUMINANCE_FLOOR = 1e-4

_SAFE_ID = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")


def match_exposure(
    source_median: float,
    target_median: float,
    base_exposure: float,
) -> float:
    """Exposure for `target` so it lands as bright as `source` under one recipe.

    Copying a look across a shoot fails when the frames were not equally
    exposed: the same +0.4 EV that flatters one shot blows out the next. This
    returns the recipe's exposure plus the stop difference between the two
    frames' median luminance, so the *look* transfers while each frame keeps its
    own correct brightness.
    """
    source = max(source_median, _LUMINANCE_FLOOR)
    target = max(target_median, _LUMINANCE_FLOOR)

    correction = math.log2(source / target)
    correction = max(-MAX_EXPOSURE_CORRECTION, min(MAX_EXPOSURE_CORRECTION, correction))

    low, high = RANGES["exposure"]
    return max(low, min(high, base_exposure + correction))


def _curve(points: list[tuple[float, float]]) -> list[CurvePoint]:
    return [CurvePoint(x=x, y=y) for x, y in points]


def _hsl(**bands: tuple[float, float, float]) -> dict[str, HSLBand]:
    """Sparse HSL spec; unnamed bands stay neutral."""
    from .schemas import HSL_BANDS

    table = {band: HSLBand() for band in HSL_BANDS}
    for name, (hue, sat, lum) in bands.items():
        table[name] = HSLBand(hue=hue, sat=sat, lum=lum)
    return table


BUILTIN_RECIPES: tuple[Recipe, ...] = (
    Recipe(
        id="airy-warm",
        name="Airy Warm",
        description="Bright and open, warm skin, gentle shadow lift. A good default.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.35,
            contrast=8.0,
            highlights=-22.0,
            shadows=32.0,
            whites=10.0,
            blacks=-6.0,
            temperature=12.0,
            tint=3.0,
            vibrance=22.0,
            clarity=8.0,
            grade_highlights=GradeZone(hue=42.0, sat=12.0, lum=4.0),
            grade_shadows=GradeZone(hue=210.0, sat=6.0, lum=2.0),
            sharpen=35.0,
        ),
    ),
    Recipe(
        id="golden-hour",
        name="Golden Hour",
        description="Low warm sun, glowing highlights, deep but open shadows.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.2,
            contrast=14.0,
            highlights=-30.0,
            shadows=28.0,
            whites=14.0,
            temperature=28.0,
            tint=6.0,
            vibrance=26.0,
            saturation=4.0,
            clarity=6.0,
            grade_highlights=GradeZone(hue=38.0, sat=24.0, lum=6.0),
            grade_midtones=GradeZone(hue=30.0, sat=10.0),
            grade_shadows=GradeZone(hue=225.0, sat=10.0),
            sharpen=30.0,
        ),
    ),
    Recipe(
        id="punchy-clean",
        name="Punchy Clean",
        description="Crisp and saturated without going harsh. Good for architecture.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.2,
            contrast=24.0,
            highlights=-18.0,
            shadows=22.0,
            whites=12.0,
            blacks=-12.0,
            temperature=6.0,
            vibrance=30.0,
            saturation=6.0,
            clarity=20.0,
            hsl=_hsl(blue=(-4.0, 18.0, -6.0), aqua=(0.0, 16.0, 0.0)),
            sharpen=48.0,
        ),
    ),
    Recipe(
        id="soft-film",
        name="Soft Film",
        description="Lifted blacks, muted colour, low contrast. Quiet and filmic.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.25,
            contrast=-8.0,
            highlights=-14.0,
            shadows=20.0,
            blacks=14.0,
            temperature=8.0,
            vibrance=8.0,
            saturation=-12.0,
            curve=_curve([(0.0, 0.045), (0.25, 0.26), (0.75, 0.755), (1.0, 0.97)]),
            grade_shadows=GradeZone(hue=195.0, sat=12.0),
            grade_highlights=GradeZone(hue=45.0, sat=10.0),
            sharpen=20.0,
            grain=18.0,
        ),
    ),
    Recipe(
        id="classic-chrome",
        name="Classic Chrome",
        description="Muted, documentary colour with firm contrast. Fuji-flavoured.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.15,
            contrast=20.0,
            highlights=-16.0,
            shadows=14.0,
            blacks=-8.0,
            temperature=-4.0,
            vibrance=6.0,
            saturation=-18.0,
            clarity=10.0,
            hsl=_hsl(red=(4.0, -8.0, 0.0), orange=(6.0, -6.0, 2.0), blue=(0.0, -10.0, -4.0)),
            grade_shadows=GradeZone(hue=205.0, sat=10.0),
            sharpen=38.0,
        ),
    ),
    Recipe(
        id="blue-hour",
        name="Blue Hour",
        description="Dusk and early evening. Cool, luminous, shadows kept open.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.4,
            contrast=10.0,
            highlights=-12.0,
            shadows=36.0,
            whites=8.0,
            temperature=-14.0,
            tint=4.0,
            vibrance=24.0,
            clarity=6.0,
            grade_shadows=GradeZone(hue=222.0, sat=18.0, lum=4.0),
            grade_highlights=GradeZone(hue=36.0, sat=14.0),
            sharpen=30.0,
            denoise=18.0,
        ),
    ),
    Recipe(
        id="night-warm",
        name="Night Warm",
        description="Lit streets and interiors. Keeps lamps from blowing, cleans noise.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.3,
            contrast=12.0,
            highlights=-42.0,
            shadows=40.0,
            whites=-6.0,
            blacks=-4.0,
            temperature=10.0,
            vibrance=20.0,
            saturation=-4.0,
            clarity=4.0,
            grade_highlights=GradeZone(hue=40.0, sat=16.0),
            grade_shadows=GradeZone(hue=215.0, sat=14.0),
            sharpen=26.0,
            denoise=48.0,
        ),
    ),
    Recipe(
        id="neutral-true",
        name="Neutral True",
        description="An honest starting point: open shadows, tamed highlights, no look.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.2,
            contrast=6.0,
            highlights=-18.0,
            shadows=20.0,
            whites=6.0,
            vibrance=10.0,
            sharpen=30.0,
        ),
    ),
)

_BUILTIN_INDEX = {recipe.id: recipe for recipe in BUILTIN_RECIPES}


def builtin_by_id(recipe_id: str) -> Recipe | None:
    return _BUILTIN_INDEX.get(recipe_id)


def recipes_dir(folder: Path) -> Path:
    path = state_dir(folder) / "recipes"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _recipe_file(folder: Path, recipe_id: str) -> Path | None:
    """Resolve a recipe ID to a path, refusing anything that escapes the folder."""
    if not _SAFE_ID.match(recipe_id):
        return None
    return recipes_dir(folder) / f"{recipe_id}.json"


def save_user_recipe(folder: Path, recipe: Recipe) -> Path:
    """Persist a user recipe. Built-in IDs cannot be shadowed."""
    if recipe.id in _BUILTIN_INDEX:
        raise ValueError(f"{recipe.id} is a built-in recipe name")

    path = _recipe_file(folder, recipe.id)
    if path is None:
        raise ValueError(f"unsafe recipe id: {recipe.id!r}")

    stored = recipe.model_copy(update={"builtin": False})
    path.write_text(json.dumps(stored.model_dump(mode="json"), indent=2), encoding="utf-8")
    return path


def list_recipes(folder: Path) -> list[Recipe]:
    """Built-ins first, then the user's own, each sorted by name."""
    user: list[Recipe] = []
    for path in sorted(recipes_dir(folder).glob("*.json")):
        try:
            user.append(Recipe.model_validate(json.loads(path.read_text(encoding="utf-8"))))
        except (json.JSONDecodeError, ValidationError, OSError) as exc:
            logger.warning("skipping unreadable recipe %s (%s)", path.name, exc)

    return [*BUILTIN_RECIPES, *sorted(user, key=lambda recipe: recipe.name.lower())]


def delete_user_recipe(folder: Path, recipe_id: str) -> bool:
    """Delete a user recipe. Built-ins are never removable."""
    if recipe_id in _BUILTIN_INDEX:
        return False

    path = _recipe_file(folder, recipe_id)
    if path is None or not path.exists():
        return False

    path.unlink()
    return True
