"""Named looks, and the maths for carrying one look across many photos.

Recipes carry whole-image parameters plus masks, restricted to forms that mean
the same thing in any photograph — a luminance range, or a gradient from a frame
edge. Hand-placed masks belong to one composition and stay with it.

The set is tuned toward bright, warm, crisp renderings rather than the dark and
moody defaults most RAW presets ship with. Strength is deliberately restrained:
a recipe is a starting point to tune, not a finished edit, and grading strong
enough to override a scene's own colour reads as garish rather than styled.
See `tests/test_recipe_design.py` for the bounds this set is held to.
"""

from __future__ import annotations

import json
import logging
import math
import re
from pathlib import Path

from pydantic import ValidationError

from .catalog import state_dir
from .schemas import (
    RANGES,
    Adjustments,
    CurvePoint,
    FullGeom,
    GlobalParams,
    GradeZone,
    HSLBand,
    LinearGeom,
    LumaRange,
    Mask,
    Recipe,
)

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


def _tonal_mask(
    name: str,
    low: float,
    high: float,
    softness: float = 0.25,
    **adjustments: float,
) -> Mask:
    """A mask selected purely by brightness — "the highlights", "the shadows".

    Composition-independent, so it does the same thing in every photograph.
    This is how a recipe warms only the lamps in a night shot, or cools only
    the shadows, without touching anything else.
    """
    return Mask(
        id=f"r-{name.lower().replace(' ', '-')}",
        name=name,
        geometry=FullGeom(),
        luma_range=LumaRange(low=low, high=high, softness=softness),
        adjustments=Adjustments(**adjustments),
        feather=0.0,
        origin="recipe",
    )


def _sky_mask(name: str, y: float = 0.34, width: float = 0.5, **adjustments: float) -> Mask:
    """A gradient falling from the top of the frame.

    "The top of the frame" is close enough to "the sky" across a travel shoot
    to be worth carrying in a recipe, and it degrades gracefully when it isn't.
    """
    return Mask(
        id=f"r-{name.lower().replace(' ', '-')}",
        name=name,
        geometry=LinearGeom(x=0.5, y=y, angle=0.0, width=width),
        adjustments=Adjustments(**adjustments),
        feather=100.0,
        origin="recipe",
    )


# Each recipe is built from colour first — split-toning between the tonal
# zones, hue-band shaping, curve shape — with tonal masks doing the local work.
# Exposure and shadow moves stay small deliberately: leaning on them is what
# flattens a photograph into haze, and the base curve already places the image
# where the camera would.
BUILTIN_RECIPES: tuple[Recipe, ...] = (
    Recipe(
        id="airy-warm",
        name="Airy Warm",
        description="Warm light, cool shadows. Skin glows, the frame stays open.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.15,
            contrast=10.0,
            highlights=-12.0,
            shadows=14.0,
            blacks=-8.0,
            temperature=6.0,
            tint=2.0,
            vibrance=12.0,
            clarity=6.0,
            curve=_curve([(0.0, 0.0), (0.28, 0.30), (0.72, 0.755), (1.0, 1.0)]),
            hsl=_hsl(orange=(4.0, 8.0, 8.0), yellow=(-3.0, 6.0, 4.0), blue=(0.0, 5.0, -8.0)),
            grade_highlights=GradeZone(hue=48.0, sat=18.0),
            grade_midtones=GradeZone(hue=40.0, sat=6.0),
            grade_shadows=GradeZone(hue=206.0, sat=13.0),
            grade_blend=70.0,
            sharpen=35.0,
        ),
        masks=[
            _tonal_mask("Warm light", low=0.55, high=1.0, temperature=10.0, saturation=6.0),
            _tonal_mask("Cool shadows", low=0.0, high=0.32, temperature=-12.0, exposure=0.12),
        ],
    ),
    Recipe(
        id="golden-hour",
        name="Golden Hour",
        description="Amber light, teal shade. The strongest warm/cool split here.",
        builtin=True,
        globals=GlobalParams(
            contrast=14.0,
            highlights=-16.0,
            blacks=-10.0,
            temperature=16.0,
            tint=4.0,
            vibrance=14.0,
            saturation=4.0,
            curve=_curve([(0.0, 0.0), (0.3, 0.31), (0.7, 0.75), (1.0, 1.0)]),
            hsl=_hsl(
                red=(6.0, 7.0, 0.0),
                orange=(3.0, 13.0, 8.0),
                yellow=(-6.0, 11.0, 4.0),
                blue=(6.0, -7.0, -10.0),
            ),
            grade_highlights=GradeZone(hue=38.0, sat=25.0),
            grade_midtones=GradeZone(hue=28.0, sat=10.0),
            grade_shadows=GradeZone(hue=196.0, sat=19.0),
            grade_blend=70.0,
            sharpen=30.0,
        ),
        masks=[
            _tonal_mask("Sunlight", low=0.5, high=1.0, temperature=18.0, saturation=8.0),
            _sky_mask("Sky warmth", y=0.3, temperature=12.0, saturation=10.0),
        ],
    ),
    Recipe(
        id="punchy-clean",
        name="Punchy Clean",
        description="Deep blues, clean whites, hard contrast. Built for architecture.",
        builtin=True,
        globals=GlobalParams(
            contrast=26.0,
            highlights=-14.0,
            whites=8.0,
            blacks=-20.0,
            vibrance=17.0,
            saturation=6.0,
            clarity=22.0,
            curve=_curve([(0.0, 0.0), (0.25, 0.21), (0.75, 0.80), (1.0, 1.0)]),
            hsl=_hsl(
                blue=(-8.0, 20.0, -16.0),
                aqua=(-4.0, 17.0, -6.0),
                green=(-8.0, 8.0, -4.0),
                orange=(2.0, 6.0, 4.0),
            ),
            grade_shadows=GradeZone(hue=222.0, sat=10.0),
            grade_highlights=GradeZone(hue=48.0, sat=7.0),
            grade_blend=70.0,
            sharpen=50.0,
        ),
        masks=[
            _sky_mask("Sky depth", y=0.36, exposure=-0.25, saturation=18.0, clarity=8.0),
        ],
    ),
    Recipe(
        id="soft-film",
        name="Soft Film",
        description="Faded black point, green shade, warm light. Quiet and filmic.",
        builtin=True,
        globals=GlobalParams(
            contrast=-6.0,
            highlights=-10.0,
            blacks=26.0,
            temperature=4.0,
            vibrance=4.0,
            saturation=-16.0,
            curve=_curve([(0.0, 0.06), (0.3, 0.32), (0.72, 0.74), (1.0, 0.94)]),
            hsl=_hsl(
                red=(8.0, -6.0, 0.0),
                orange=(6.0, -5.0, 4.0),
                green=(-10.0, -8.0, 0.0),
                blue=(10.0, -4.0, 0.0),
            ),
            grade_shadows=GradeZone(hue=150.0, sat=16.0),
            grade_midtones=GradeZone(hue=42.0, sat=6.0),
            grade_highlights=GradeZone(hue=44.0, sat=14.0),
            grade_blend=70.0,
            sharpen=18.0,
            grain=22.0,
        ),
        masks=[
            _tonal_mask("Faded shade", low=0.0, high=0.3, saturation=-14.0, contrast=-10.0),
        ],
    ),
    Recipe(
        id="classic-chrome",
        name="Classic Chrome",
        description="Muted documentary colour, cool shade, firm blacks. Fuji-flavoured.",
        builtin=True,
        globals=GlobalParams(
            contrast=24.0,
            highlights=-14.0,
            blacks=-16.0,
            temperature=-4.0,
            vibrance=2.0,
            saturation=-26.0,
            clarity=12.0,
            curve=_curve([(0.0, 0.0), (0.26, 0.22), (0.74, 0.78), (1.0, 0.98)]),
            hsl=_hsl(
                red=(6.0, -8.0, -4.0),
                orange=(8.0, -6.0, 2.0),
                yellow=(-8.0, -10.0, 0.0),
                blue=(4.0, -8.0, -10.0),
            ),
            grade_shadows=GradeZone(hue=208.0, sat=15.0),
            grade_highlights=GradeZone(hue=40.0, sat=8.0),
            grade_blend=70.0,
            sharpen=40.0,
        ),
        masks=[
            _tonal_mask("Cool shade", low=0.0, high=0.34, temperature=-14.0, saturation=-8.0),
        ],
    ),
    Recipe(
        id="blue-hour",
        name="Blue Hour",
        description="Dusk. Deep blue shade against the warmth of switched-on lights.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.2,
            contrast=12.0,
            highlights=-10.0,
            shadows=12.0,
            blacks=-10.0,
            temperature=-16.0,
            tint=4.0,
            vibrance=16.0,
            curve=_curve([(0.0, 0.0), (0.3, 0.30), (0.72, 0.76), (1.0, 1.0)]),
            hsl=_hsl(blue=(-6.0, 18.0, 6.0), aqua=(0.0, 14.0, 4.0), orange=(4.0, 11.0, 6.0)),
            grade_shadows=GradeZone(hue=228.0, sat=23.0),
            grade_midtones=GradeZone(hue=214.0, sat=8.0),
            grade_highlights=GradeZone(hue=36.0, sat=14.0),
            grade_blend=70.0,
            sharpen=30.0,
            denoise=20.0,
        ),
        masks=[
            _tonal_mask("Lit windows", low=0.6, high=1.0, temperature=22.0, saturation=12.0),
            _sky_mask("Dusk sky", y=0.32, temperature=-14.0, saturation=14.0),
        ],
    ),
    Recipe(
        id="night-warm",
        name="Night Warm",
        description="Lamps stay amber and unblown, shadows go clean and cool.",
        builtin=True,
        globals=GlobalParams(
            exposure=0.2,
            contrast=16.0,
            highlights=-34.0,
            shadows=16.0,
            blacks=-24.0,
            temperature=8.0,
            vibrance=13.0,
            saturation=-4.0,
            curve=_curve([(0.0, 0.0), (0.28, 0.24), (0.74, 0.81), (1.0, 0.99)]),
            hsl=_hsl(orange=(2.0, 16.0, 4.0), yellow=(-6.0, 10.0, 0.0), blue=(0.0, 10.0, -10.0)),
            grade_highlights=GradeZone(hue=32.0, sat=22.0),
            grade_shadows=GradeZone(hue=234.0, sat=18.0),
            grade_blend=70.0,
            sharpen=26.0,
            denoise=50.0,
        ),
        masks=[
            _tonal_mask("Lamps", low=0.62, high=1.0, temperature=20.0, saturation=14.0, highlights=-18.0),
            _tonal_mask("Clean dark", low=0.0, high=0.28, temperature=-14.0, saturation=-10.0),
        ],
    ),
    Recipe(
        id="neutral-true",
        name="Neutral True",
        description="No look. Just a clean, honest starting point to build from.",
        builtin=True,
        globals=GlobalParams(
            contrast=8.0,
            highlights=-10.0,
            blacks=-6.0,
            vibrance=7.0,
            sharpen=32.0,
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
