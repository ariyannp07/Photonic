/**
 * Crop and straighten.
 *
 * The point of cropping a 40MP frame is that you can throw away half of it and
 * still have more resolution than most uses need. So the output is always sized
 * to the *source pixels the crop actually covers* — a crop to half the width of
 * a 7752px frame yields a real 3876px file, not an upscaled fake. Nothing is
 * resampled unless you straighten.
 *
 * The crop rectangle is axis-aligned in a frame rotated by `angle` about the
 * image centre, with x/y/w/h given as fractions of the original image.
 */

import type { Crop } from "../types";

export interface OutputSize {
  width: number;
  height: number;
  megapixels: number;
}

export const ASPECT_PRESETS = [
  { id: "free", label: "Free", ratio: null },
  { id: "original", label: "Original", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "2:3", label: "2:3", ratio: 2 / 3 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
] as const;

export type AspectPresetId = (typeof ASPECT_PRESETS)[number]["id"];

export const FULL_FRAME: Crop = { x: 0, y: 0, w: 1, h: 1, angle: 0, turns: 0 };

export function isFullFrame(crop: Crop): boolean {
  return (
    crop.turns === 0 &&
    Math.abs(crop.x) < 1e-6 &&
    Math.abs(crop.y) < 1e-6 &&
    Math.abs(crop.w - 1) < 1e-6 &&
    Math.abs(crop.h - 1) < 1e-6 &&
    Math.abs(crop.angle) < 1e-6
  );
}

/**
 * The frame the photographer is looking at.
 *
 * A quarter turn swaps width for height, and everything downstream — the crop
 * rectangle, the aspect presets, the output size — is expressed in the turned
 * frame rather than in the sensor's. A portrait shot held sideways should
 * behave like a portrait once you have stood it up.
 */
export function rotatedSize(
  width: number,
  height: number,
  turns: number,
): { width: number; height: number } {
  return turns % 2 === 0 ? { width, height } : { width: height, height: width };
}

export function rotatedAspect(width: number, height: number, turns: number): number {
  const size = rotatedSize(width, height, turns);
  return size.height > 0 ? size.width / size.height : 1.5;
}

/**
 * Turn the picture, taking any existing crop with it.
 *
 * Rotating must not throw away framing you have already chosen, so the
 * rectangle is carried into the new orientation rather than reset. A crop of
 * her face stays on her face.
 */
export function rotateCrop(crop: Crop, quarterTurns: number): Crop {
  const steps = ((quarterTurns % 4) + 4) % 4;
  let next = crop;

  for (let step = 0; step < steps; step++) {
    next = {
      ...next,
      // One turn clockwise: the old top-left corner becomes the new top-right.
      x: 1 - next.y - next.h,
      y: next.x,
      w: next.h,
      h: next.w,
    };
  }

  return { ...next, turns: (((crop.turns + steps) % 4) + 4) % 4 };
}

/**
 * What the preview should be framed to.
 *
 * Inside crop mode you need the whole picture to drag a rectangle around in —
 * but it still has to be the *rotated* picture, or the rectangle you drag would
 * be placed on a frame you cannot see. Outside crop mode you get the final
 * framing. Both the render step and the viewer ask this one question, so the
 * canvas that is drawn and the canvas that is shown can never disagree.
 */
export function previewFraming(crop: Crop, cropMode: boolean): Crop {
  return cropMode ? { ...FULL_FRAME, turns: crop.turns } : crop;
}

/** Pixel dimensions of the exported file for this crop. */
export function cropOutputSize(crop: Crop, sourceWidth: number, sourceHeight: number): OutputSize {
  const frame = rotatedSize(sourceWidth, sourceHeight, crop.turns);
  const width = Math.max(1, Math.round(crop.w * frame.width));
  const height = Math.max(1, Math.round(crop.h * frame.height));
  return { width, height, megapixels: (width * height) / 1e6 };
}

/** The crop's four corners in source space, as fractions of the image. */
export function cropCorners(crop: Crop, imageAspect: number): { x: number; y: number }[] {
  const radians = (crop.angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;

  // Rotation is a physical operation, so it happens in a space where one unit
  // is the same distance horizontally and vertically. Working directly in
  // normalized coordinates would shear the rectangle on a non-square image.
  const halfW = (crop.w / 2) * imageAspect;
  const halfH = crop.h / 2;

  return [
    [-halfW, -halfH],
    [halfW, -halfH],
    [halfW, halfH],
    [-halfW, halfH],
  ].map(([dx, dy]) => ({
    x: cx + (dx! * cos - dy! * sin) / imageAspect,
    y: cy + (dx! * sin + dy! * cos),
  }));
}

/** True when every corner of the (possibly rotated) crop lies inside the image. */
export function cropFitsInside(crop: Crop, imageAspect: number): boolean {
  return cropCorners(crop, imageAspect).every(
    (corner) => corner.x >= -1e-6 && corner.x <= 1 + 1e-6 && corner.y >= -1e-6 && corner.y <= 1 + 1e-6,
  );
}

/**
 * Shrink a crop about its centre until it fits inside the image.
 *
 * Straightening rotates the frame, which pulls the corners of an
 * already-full-frame crop outside the picture and would leave blank wedges in
 * the export. Shrinking to fit is what every editor does instead.
 */
/**
 * Clean up floating-point noise so a crop is always representable.
 *
 * The bisection below lands on values like -9.8e-07 for what is arithmetically
 * zero. That is invisible in the image and fatal at the boundary: the schema
 * rejects a negative origin, which failed the *entire* edit save, crop and
 * adjustments together.
 */
function snapCrop(crop: Crop): Crop {
  const clean = (value: number) => (Math.abs(value) < 1e-6 ? 0 : value);

  const w = Math.min(Math.max(clean(crop.w), 1e-4), 1);
  const h = Math.min(Math.max(clean(crop.h), 1e-4), 1);
  const x = Math.min(Math.max(clean(crop.x), 0), 1 - w);
  const y = Math.min(Math.max(clean(crop.y), 0), 1 - h);

  return { ...crop, x, y, w, h };
}

export function constrainCrop(crop: Crop, imageAspect: number): Crop {
  // Keep the centre inside the frame first, or shrinking cannot rescue it.
  const cx = Math.min(Math.max(crop.x + crop.w / 2, 0), 1);
  const cy = Math.min(Math.max(crop.y + crop.h / 2, 0), 1);

  let low = 0;
  let high = 1;
  const at = (scale: number): Crop => ({
    ...crop,
    w: crop.w * scale,
    h: crop.h * scale,
    x: cx - (crop.w * scale) / 2,
    y: cy - (crop.h * scale) / 2,
  });

  if (cropFitsInside(at(1), imageAspect)) return snapCrop(at(1));

  // 24 bisection steps lands well inside single-pixel accuracy on a 40MP frame.
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (cropFitsInside(at(mid), imageAspect)) low = mid;
    else high = mid;
  }
  return snapCrop(at(low));
}

/** A crop of the given aspect ratio, centred and as large as will fit.
 *  `imageAspect` is the aspect of the frame *after* rotation. */
export function cropForAspect(
  ratio: number,
  imageAspect: number,
  angle: number,
  turns = 0,
): Crop {
  // Ratio is width:height in real proportions; convert to normalized units.
  const normalized = ratio / imageAspect;

  let w = 1;
  let h = w / normalized;
  if (h > 1) {
    h = 1;
    w = h * normalized;
  }

  return constrainCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h, angle, turns }, imageAspect);
}

/**
 * Bounding box of the crop in source pixels.
 *
 * Export uses this to skip tiles the crop cannot see, which is most of them on
 * a tight crop — a 2× crop touches roughly a quarter of the tiles.
 */
export function cropSourceBounds(
  crop: Crop,
  sourceWidth: number,
  sourceHeight: number,
): { left: number; top: number; right: number; bottom: number } {
  const frame = rotatedSize(sourceWidth, sourceHeight, crop.turns);
  const corners = cropCorners(crop, frame.width / frame.height);

  // Corners are in the turned frame; tiles are stored in the sensor's, so the
  // rotation has to be undone before a tile can be skipped by position.
  const source = corners.map((corner) =>
    unturnPoint(corner.x * frame.width, corner.y * frame.height, crop.turns, sourceWidth, sourceHeight),
  );
  const xs = source.map((point) => point.x);
  const ys = source.map((point) => point.y);

  return {
    left: Math.floor(Math.min(...xs)),
    top: Math.floor(Math.min(...ys)),
    right: Math.ceil(Math.max(...xs)),
    bottom: Math.ceil(Math.max(...ys)),
  };
}

/** A point in the turned frame, expressed back in sensor pixels. */
function unturnPoint(
  x: number,
  y: number,
  turns: number,
  sourceWidth: number,
  sourceHeight: number,
): { x: number; y: number } {
  switch (((turns % 4) + 4) % 4) {
    case 1:
      return { x: y, y: sourceHeight - x };
    case 2:
      return { x: sourceWidth - x, y: sourceHeight - y };
    case 3:
      return { x: sourceWidth - y, y: x };
    default:
      return { x, y };
  }
}

/**
 * Set up a canvas transform that draws sensor pixels into the turned frame.
 *
 * Quarter turns are exact: no interpolation, no resampling, every output pixel
 * is a source pixel moved. Only `angle` costs anything.
 */
function applyQuarterTurn(
  target: CanvasRenderingContext2D,
  turns: number,
  sourceWidth: number,
  sourceHeight: number,
): void {
  const quarter = Math.PI / 2;
  switch (((turns % 4) + 4) % 4) {
    case 1:
      target.translate(sourceHeight, 0);
      target.rotate(quarter);
      break;
    case 2:
      target.translate(sourceWidth, sourceHeight);
      target.rotate(2 * quarter);
      break;
    case 3:
      target.translate(0, sourceWidth);
      target.rotate(3 * quarter);
      break;
    default:
      break;
  }
}

/**
 * Copy the cropped, straightened region out of a fully rendered frame.
 *
 * Used identically by the preview and the export, so what you frame is what you
 * get. With no rotation this is a straight pixel copy and loses nothing.
 */
export function drawCropped(
  source: CanvasImageSource,
  crop: Crop,
  sourceWidth: number,
  sourceHeight: number,
  target: CanvasRenderingContext2D,
  targetWidth: number,
  targetHeight: number,
): void {
  // The crop rectangle describes the turned frame, so the centre it is measured
  // from is in turned pixels too.
  const frame = rotatedSize(sourceWidth, sourceHeight, crop.turns);
  const centreX = (crop.x + crop.w / 2) * frame.width;
  const centreY = (crop.y + crop.h / 2) * frame.height;

  target.save();
  target.imageSmoothingEnabled = true;
  target.imageSmoothingQuality = "high";
  target.clearRect(0, 0, targetWidth, targetHeight);

  // Scale covers the preview case, where the render is proxy-sized but the
  // target is drawn at whatever size the screen needs.
  const scale = targetWidth / (crop.w * frame.width);

  target.translate(targetWidth / 2, targetHeight / 2);
  target.scale(scale, scale);
  target.rotate((-crop.angle * Math.PI) / 180);
  target.translate(-centreX, -centreY);
  applyQuarterTurn(target, crop.turns, sourceWidth, sourceHeight);
  target.drawImage(source, 0, 0, sourceWidth, sourceHeight);
  target.restore();
}
