/** Neutral starting values, and the pure helpers for changing them.
 *
 * Every helper returns a new object. Nothing here mutates its input, so undo
 * history can simply hold references to previous states.
 */

import {
  HSL_BANDS,
  type Adjustments,
  type Edit,
  type Geometry,
  type GlobalParams,
  type Mask,
  type MaskKind,
} from "../types";

export const NEUTRAL_ADJUSTMENTS: Adjustments = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  clarity: 0,
  dehaze: 0,
};

export function neutralHsl(): Record<string, { hue: number; sat: number; lum: number }> {
  return Object.fromEntries(HSL_BANDS.map((band) => [band, { hue: 0, sat: 0, lum: 0 }]));
}

export function identityCurve() {
  return [
    { x: 0, y: 0 },
    { x: 0.25, y: 0.25 },
    { x: 0.75, y: 0.75 },
    { x: 1, y: 1 },
  ];
}

export function neutralGlobals(): GlobalParams {
  return {
    ...NEUTRAL_ADJUSTMENTS,
    curve: identityCurve(),
    hsl: neutralHsl(),
    grade_shadows: { hue: 0, sat: 0, lum: 0 },
    grade_midtones: { hue: 0, sat: 0, lum: 0 },
    grade_highlights: { hue: 0, sat: 0, lum: 0 },
    grade_blend: 50,
    sharpen: 0,
    denoise: 0,
    vignette: 0,
    grain: 0,
  };
}

export function neutralEdit(): Edit {
  return {
    version: 1,
    source: "raw",
    globals: neutralGlobals(),
    masks: [],
    crop: { x: 0, y: 0, w: 1, h: 1, angle: 0, turns: 0 },
    recipe: null,
  };
}

export function setGlobal<K extends keyof GlobalParams>(
  edit: Edit,
  key: K,
  value: GlobalParams[K],
): Edit {
  return { ...edit, globals: { ...edit.globals, [key]: value } };
}

export function setMaskAdjustment<K extends keyof Adjustments>(
  edit: Edit,
  maskId: string,
  key: K,
  value: Adjustments[K],
): Edit {
  return {
    ...edit,
    masks: edit.masks.map((mask) =>
      mask.id === maskId
        ? { ...mask, adjustments: { ...mask.adjustments, [key]: value } }
        : mask,
    ),
  };
}

export function updateMask(edit: Edit, maskId: string, patch: Partial<Mask>): Edit {
  return {
    ...edit,
    masks: edit.masks.map((mask) => (mask.id === maskId ? { ...mask, ...patch } : mask)),
  };
}

export function removeMask(edit: Edit, maskId: string): Edit {
  return { ...edit, masks: edit.masks.filter((mask) => mask.id !== maskId) };
}

let maskCounter = 0;

export function createMask(kind: MaskKind): Mask {
  maskCounter += 1;
  const id = `m${Date.now().toString(36)}${maskCounter}`;

  const geometry: Geometry =
    kind === "radial"
      ? { kind: "radial", cx: 0.5, cy: 0.5, rx: 0.28, ry: 0.28, angle: 0 }
      : kind === "linear"
        ? { kind: "linear", x: 0.5, y: 0.35, angle: 0, width: 0.35 }
        : kind === "full"
          ? { kind: "full" }
          : kind === "polygon"
            ? { kind: "polygon", points: [] }
            : { kind: "brush", strokes: [] };

  const label =
    kind === "radial"
      ? "Radial"
      : kind === "linear"
        ? "Graduated"
        : kind === "full"
          ? "Brightness range"
          : kind === "polygon"
            ? "Outline"
            : "Brush";

  return {
    id,
    name: label,
    geometry,
    adjustments: { ...NEUTRAL_ADJUSTMENTS },
    // A whole-frame mask is meaningless without a range, so it arrives with one.
    feather: kind === "full" ? 0 : 60,
    opacity: 100,
    invert: false,
    luma_range: kind === "full" ? { low: 0.55, high: 1, softness: 0.25 } : null,
    enabled: true,
    origin: "manual",
    note: "",
  };
}

/** True when a mask would have no visible effect, so the UI can flag it. */
export function maskIsNeutral(mask: Mask): boolean {
  return Object.values(mask.adjustments).every((value) => value === 0);
}

/**
 * Rebuild this edit on the camera's own JPEG.
 *
 * Sometimes the camera's rendering is simply better than anything worth doing
 * to the RAW, and the honest response is to keep it. Its look is already baked
 * into those pixels, so the adjustments come off — leaving a +0.5 exposure on
 * top would apply the same intent twice, and a mask tuned against the RAW
 * render is aimed at tones that are no longer there.
 *
 * The crop survives. Where a picture starts and ends is a separate decision
 * from how it is rendered, and it would be rude to throw away framing while
 * answering a question about colour.
 */
export function adoptCameraJpeg(edit: Edit): Edit {
  return {
    ...edit,
    source: "jpeg",
    globals: neutralGlobals(),
    masks: [],
    recipe: null,
  };
}

/** True when the edit differs from a fresh, unedited image. */
export function isEdited(edit: Edit): boolean {
  const neutral = neutralGlobals();
  const changed = (Object.keys(neutral) as (keyof GlobalParams)[]).some((key) => {
    if (key === "curve" || key === "hsl") return false;
    return JSON.stringify(edit.globals[key]) !== JSON.stringify(neutral[key]);
  });
  const curveMoved = JSON.stringify(edit.globals.curve) !== JSON.stringify(identityCurve());
  const hslMoved = JSON.stringify(edit.globals.hsl) !== JSON.stringify(neutralHsl());
  return changed || curveMoved || hslMoved || edit.masks.length > 0;
}
