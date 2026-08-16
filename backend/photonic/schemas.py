"""Edit parameter model.

This module is the contract shared by the backend, the GLSL renderer and the
chat agent. Every value that reaches the shader passes through here first and is
clamped to a known range, so malformed input (hand-edited sidecars, a model
returning nonsense) can never produce an undefined render.

All models are frozen: applying an edit returns a new object rather than
mutating the existing one.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# Slider ranges, also served to the chat agent so it proposes values in-domain.
# Kept as plain data so the frontend and the agent prompt share one source.
RANGES: dict[str, tuple[float, float]] = {
    "exposure": (-5.0, 5.0),
    "contrast": (-100.0, 100.0),
    "highlights": (-100.0, 100.0),
    "shadows": (-100.0, 100.0),
    "whites": (-100.0, 100.0),
    "blacks": (-100.0, 100.0),
    "temperature": (-100.0, 100.0),
    "tint": (-100.0, 100.0),
    "vibrance": (-100.0, 100.0),
    "saturation": (-100.0, 100.0),
    "clarity": (-100.0, 100.0),
    "dehaze": (-100.0, 100.0),
    "sharpen": (0.0, 100.0),
    "denoise": (0.0, 100.0),
    "vignette": (-100.0, 100.0),
    "grain": (0.0, 100.0),
}

HSL_BANDS = ("red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta")


class Frozen(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class HSLBand(Frozen):
    """Per-colour-band adjustment. Hue in degrees, sat/lum as percentages."""

    hue: float = Field(default=0.0, ge=-100.0, le=100.0)
    sat: float = Field(default=0.0, ge=-100.0, le=100.0)
    lum: float = Field(default=0.0, ge=-100.0, le=100.0)


class GradeZone(Frozen):
    """Colour grading for one tonal zone (shadows / midtones / highlights)."""

    hue: float = Field(default=0.0, ge=0.0, le=360.0)
    sat: float = Field(default=0.0, ge=0.0, le=100.0)
    lum: float = Field(default=0.0, ge=-100.0, le=100.0)


class CurvePoint(Frozen):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)


def _default_curve() -> list[CurvePoint]:
    """Identity curve: endpoints plus two interior handles for direct dragging."""
    return [
        CurvePoint(x=0.0, y=0.0),
        CurvePoint(x=0.25, y=0.25),
        CurvePoint(x=0.75, y=0.75),
        CurvePoint(x=1.0, y=1.0),
    ]


def _default_hsl() -> dict[str, HSLBand]:
    return {band: HSLBand() for band in HSL_BANDS}


class Adjustments(Frozen):
    """Tone and colour adjustments.

    Used both globally and, as a subset, inside a mask. Fields left at their
    defaults are no-ops in the shader.
    """

    # Light
    exposure: float = Field(default=0.0, ge=-5.0, le=5.0)
    contrast: float = Field(default=0.0, ge=-100.0, le=100.0)
    highlights: float = Field(default=0.0, ge=-100.0, le=100.0)
    shadows: float = Field(default=0.0, ge=-100.0, le=100.0)
    whites: float = Field(default=0.0, ge=-100.0, le=100.0)
    blacks: float = Field(default=0.0, ge=-100.0, le=100.0)

    # Colour
    temperature: float = Field(default=0.0, ge=-100.0, le=100.0)
    tint: float = Field(default=0.0, ge=-100.0, le=100.0)
    vibrance: float = Field(default=0.0, ge=-100.0, le=100.0)
    saturation: float = Field(default=0.0, ge=-100.0, le=100.0)

    # Presence
    clarity: float = Field(default=0.0, ge=-100.0, le=100.0)
    dehaze: float = Field(default=0.0, ge=-100.0, le=100.0)


class GlobalParams(Adjustments):
    """Whole-image parameters: everything in Adjustments plus image-wide modules
    that have no meaning inside a mask."""

    curve: list[CurvePoint] = Field(default_factory=_default_curve, max_length=16)
    hsl: dict[str, HSLBand] = Field(default_factory=_default_hsl)

    grade_shadows: GradeZone = Field(default_factory=GradeZone)
    grade_midtones: GradeZone = Field(default_factory=GradeZone)
    grade_highlights: GradeZone = Field(default_factory=GradeZone)
    grade_blend: float = Field(default=50.0, ge=0.0, le=100.0)

    # Detail
    sharpen: float = Field(default=0.0, ge=0.0, le=100.0)
    denoise: float = Field(default=0.0, ge=0.0, le=100.0)

    # Effects
    vignette: float = Field(default=0.0, ge=-100.0, le=100.0)
    grain: float = Field(default=0.0, ge=0.0, le=100.0)


class RadialGeom(Frozen):
    kind: Literal["radial"] = "radial"
    cx: float = Field(default=0.5, ge=-1.0, le=2.0)
    cy: float = Field(default=0.5, ge=-1.0, le=2.0)
    rx: float = Field(default=0.25, gt=0.0, le=3.0)
    ry: float = Field(default=0.25, gt=0.0, le=3.0)
    angle: float = Field(default=0.0, ge=-180.0, le=180.0)


class LinearGeom(Frozen):
    kind: Literal["linear"] = "linear"
    x: float = Field(default=0.5, ge=-1.0, le=2.0)
    y: float = Field(default=0.5, ge=-1.0, le=2.0)
    angle: float = Field(default=0.0, ge=-180.0, le=180.0)
    width: float = Field(default=0.3, gt=0.0, le=3.0)


class BrushStroke(Frozen):
    x: float
    y: float
    radius: float = Field(gt=0.0, le=1.0)


class BrushGeom(Frozen):
    kind: Literal["brush"] = "brush"
    strokes: list[BrushStroke] = Field(default_factory=list, max_length=4000)


class PolygonPoint(Frozen):
    x: float = Field(ge=-1.0, le=2.0)
    y: float = Field(ge=-1.0, le=2.0)


# Enough to trace a building, a face, a plate of food; small enough to pack into
# a texture the shader can read without straining uniform limits.
MAX_POLYGON_POINTS = 24


class PolygonGeom(Frozen):
    """An arbitrary outline drawn around a composition element.

    Radial and graduated masks are shapes the photograph has to fit; a polygon
    fits the photograph. It is the difference between "brighten roughly where
    her face is" and "brighten her, and not the wall behind her".
    """

    kind: Literal["polygon"] = "polygon"
    points: list[PolygonPoint] = Field(default_factory=list, max_length=MAX_POLYGON_POINTS)


class FullGeom(Frozen):
    """Covers the whole frame. Only useful combined with a luminance range —
    together they express "the highlights" or "the shadows" as a mask, which is
    what lets a recipe carry local adjustments that transfer between photos."""

    kind: Literal["full"] = "full"


Geometry = RadialGeom | LinearGeom | BrushGeom | FullGeom | PolygonGeom


class LumaRange(Frozen):
    """Restricts a mask to a luminance band, so 'brighten her, not the sky' is
    one drag plus one range tweak."""

    low: float = Field(default=0.0, ge=0.0, le=1.0)
    high: float = Field(default=1.0, ge=0.0, le=1.0)
    softness: float = Field(default=0.2, ge=0.0, le=1.0)


class Mask(Frozen):
    id: str
    name: str = "Mask"
    geometry: Geometry = Field(discriminator="kind")
    adjustments: Adjustments = Field(default_factory=Adjustments)
    feather: float = Field(default=50.0, ge=0.0, le=100.0)
    opacity: float = Field(default=100.0, ge=0.0, le=100.0)
    invert: bool = False
    luma_range: LumaRange | None = None
    enabled: bool = True

    # What this mask is for, in words: "her face — luminous but cooler than the
    # venue behind her". Lets the assistant reason about a specific mask rather
    # than guessing which of five radials the user means, and survives between
    # sessions so the intent is not lost the moment the chat scrolls away.
    note: str = Field(default="", max_length=300)

    # Whether this mask survives being copied to another photo. A mask that
    # came from a recipe is defined in tonal or framing terms ("the
    # highlights", "the top of the frame") and transfers meaningfully; one the
    # user placed by hand is tied to where the subject happens to sit, and
    # copying it would land the adjustment on a wall in the next shot.
    origin: Literal["manual", "recipe"] = "manual"


class Crop(Frozen):
    """Crop, rotation and straightening, in normalized image coordinates.

    Two separate ideas about angle live here. `turns` is a quarter turn — a
    lossless transpose of the pixels, for a photo that is simply the wrong way
    up. `angle` is straightening — a real resample of a degree or two, for a
    horizon that is not level. Keeping them apart means levelling a horizon
    never costs the quality a 90° rotation should not cost.

    x/y/w/h describe the rectangle *after* the quarter turn, which is the frame
    the photographer is looking at while they drag it.

    Values are *clamped* rather than rejected. Geometry arriving from the
    browser carries floating-point noise — a full-frame crop computes an origin
    of -9.8e-07 instead of 0 — and rejecting that failed the whole edit save,
    losing the adjustments along with the crop. A ten-millionth of a pixel is
    not a validation problem.
    """

    x: float = 0.0
    y: float = 0.0
    w: float = 1.0
    h: float = 1.0
    angle: float = Field(default=0.0, ge=-45.0, le=45.0)
    # Quarter turns clockwise, 0–3. Absent from sidecars written before rotation
    # existed, which is exactly why it defaults rather than being required.
    turns: int = Field(default=0, ge=0, le=3)

    @field_validator("x", "y", mode="before")
    @classmethod
    def _clamp_origin(cls, value: float) -> float:
        return min(max(float(value), 0.0), 1.0)

    @field_validator("w", "h", mode="before")
    @classmethod
    def _clamp_size(cls, value: float) -> float:
        return min(max(float(value), 1e-4), 1.0)

    @field_validator("turns", mode="before")
    @classmethod
    def _wrap_turns(cls, value: int) -> int:
        # Rotation is cyclic, so four rights are none and one left is three
        # rights. Wrapping is the meaning of the field, not leniency.
        return int(value) % 4


# Bumped when the sidecar layout changes incompatibly.
EDIT_VERSION = 1

# The renderer unrolls its mask loop at compile time; keep this in step with
# MAX_MASKS in the GLSL.
MAX_MASKS = 8


class Edit(Frozen):
    """A complete non-destructive edit for one image."""

    version: int = EDIT_VERSION
    source: Literal["raw", "jpeg"] = "raw"
    globals: GlobalParams = Field(default_factory=GlobalParams)
    masks: list[Mask] = Field(default_factory=list, max_length=MAX_MASKS)
    crop: Crop = Field(default_factory=Crop)
    recipe: str | None = None


MAX_RATING = 5

# "reject" survives as a marker rather than deleting anything — the point of a
# non-destructive editor is that nothing is thrown away on a first pass.
PhotoFlag = Literal["none", "pick", "reject"]


class Sidecar(Frozen):
    """Everything stored for one photo.

    Rating and flag are deliberately *not* part of `Edit`. They describe the
    photograph, not how to render it, and folding them in would mean copying a
    look across a selection also stamped its rating onto every frame.
    """

    edit: Edit = Field(default_factory=Edit)
    rating: int = Field(default=0, ge=0, le=MAX_RATING)
    flag: PhotoFlag = "none"

    # A scratchpad for this photograph: what the picture is, what it is meant to
    # feel like, what has already been tried. Written by the user or by the
    # assistant, and read back to the assistant on every request so a
    # conversation about one photo can pick up where it left off.
    notes: str = Field(default="", max_length=4000)


class Recipe(Frozen):
    """A named, reusable look.

    Carries local adjustments as well as whole-image ones. Recipe masks are
    restricted to forms that mean the same thing in any photograph — a
    luminance range, or a gradient from an edge of the frame — so applying a
    look can shape *where* it lands, not just what the global sliders do.
    """

    id: str
    name: str
    description: str = ""
    globals: GlobalParams
    masks: list[Mask] = Field(default_factory=list, max_length=MAX_MASKS)
    builtin: bool = False
