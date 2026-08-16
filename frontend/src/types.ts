/** Mirrors backend/photonic/schemas.py. Kept in step by the API's validation:
 *  anything out of range is rejected on save, so drift shows up immediately. */

export const HSL_BANDS = [
  "red",
  "orange",
  "yellow",
  "green",
  "aqua",
  "blue",
  "purple",
  "magenta",
] as const;

export type HslBandName = (typeof HSL_BANDS)[number];

export interface HSLBand {
  hue: number;
  sat: number;
  lum: number;
}

export interface GradeZone {
  hue: number;
  sat: number;
  lum: number;
}

export interface CurvePoint {
  x: number;
  y: number;
}

export interface Adjustments {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  clarity: number;
  dehaze: number;
}

export interface GlobalParams extends Adjustments {
  curve: CurvePoint[];
  hsl: Record<string, HSLBand>;
  grade_shadows: GradeZone;
  grade_midtones: GradeZone;
  grade_highlights: GradeZone;
  grade_blend: number;
  sharpen: number;
  denoise: number;
  vignette: number;
  grain: number;
}

export type MaskKind = "radial" | "linear" | "brush" | "full" | "polygon";

/** Recipe masks are defined in tonal or framing terms and survive being copied
 *  between photos; hand-placed ones do not. */
export type MaskOrigin = "manual" | "recipe";

export interface RadialGeom {
  kind: "radial";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  angle: number;
}

export interface LinearGeom {
  kind: "linear";
  x: number;
  y: number;
  angle: number;
  width: number;
}

export interface BrushStroke {
  x: number;
  y: number;
  radius: number;
}

export interface BrushGeom {
  kind: "brush";
  strokes: BrushStroke[];
}

/** Whole frame; shaped by a luminance range rather than by position. */
export interface FullGeom {
  kind: "full";
}

export interface PolygonPoint {
  x: number;
  y: number;
}

/** An outline traced around a composition element, so a mask fits the
 *  photograph rather than the photograph fitting the mask. */
export interface PolygonGeom {
  kind: "polygon";
  points: PolygonPoint[];
}

export type Geometry = RadialGeom | LinearGeom | BrushGeom | FullGeom | PolygonGeom;

export interface LumaRange {
  low: number;
  high: number;
  softness: number;
}

export interface Mask {
  id: string;
  name: string;
  geometry: Geometry;
  adjustments: Adjustments;
  feather: number;
  opacity: number;
  invert: boolean;
  luma_range: LumaRange | null;
  enabled: boolean;
  /** What this mask is for, in words. Read and written by the assistant. */
  note: string;
  origin: MaskOrigin;
}

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Straightening, in degrees. Costs a resample. */
  angle: number;
  /** Quarter turns clockwise, 0–3. Lossless. */
  turns: number;
}

export interface Edit {
  version: number;
  source: "raw" | "jpeg";
  globals: GlobalParams;
  masks: Mask[];
  crop: Crop;
  recipe: string | null;
}

export interface Recipe {
  id: string;
  name: string;
  description: string;
  globals: GlobalParams;
  masks: Mask[];
  builtin: boolean;
}

export type PhotoFlag = "none" | "pick" | "reject";

export const MAX_RATING = 5;

export interface ImageSummary {
  id: string;
  has_raw: boolean;
  has_jpeg: boolean;
  edited: boolean;
  rating: number;
  flag: PhotoFlag;
}

export interface ProxyImage {
  width: number;
  height: number;
  pixels: Uint16Array;
}

export interface ChatResult {
  changes: Record<string, number>;
  explanation: string;
  edit: Edit;
  notes: string;
  mask_summary: string[];
}
