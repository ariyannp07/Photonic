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

export const FULL_FRAME: Crop = { x: 0, y: 0, w: 1, h: 1, angle: 0 };

export function isFullFrame(crop: Crop): boolean {
  return (
    Math.abs(crop.x) < 1e-6 &&
    Math.abs(crop.y) < 1e-6 &&
    Math.abs(crop.w - 1) < 1e-6 &&
    Math.abs(crop.h - 1) < 1e-6 &&
    Math.abs(crop.angle) < 1e-6
  );
}

/** Pixel dimensions of the exported file for this crop. */
export function cropOutputSize(crop: Crop, sourceWidth: number, sourceHeight: number): OutputSize {
  const width = Math.max(1, Math.round(crop.w * sourceWidth));
  const height = Math.max(1, Math.round(crop.h * sourceHeight));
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

/** A crop of the given aspect ratio, centred and as large as will fit. */
export function cropForAspect(ratio: number, imageAspect: number, angle: number): Crop {
  // Ratio is width:height in real proportions; convert to normalized units.
  const normalized = ratio / imageAspect;

  let w = 1;
  let h = w / normalized;
  if (h > 1) {
    h = 1;
    w = h * normalized;
  }

  return constrainCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h, angle }, imageAspect);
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
  const corners = cropCorners(crop, sourceWidth / sourceHeight);
  const xs = corners.map((corner) => corner.x * sourceWidth);
  const ys = corners.map((corner) => corner.y * sourceHeight);

  return {
    left: Math.floor(Math.min(...xs)),
    top: Math.floor(Math.min(...ys)),
    right: Math.ceil(Math.max(...xs)),
    bottom: Math.ceil(Math.max(...ys)),
  };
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
  const centreX = (crop.x + crop.w / 2) * sourceWidth;
  const centreY = (crop.y + crop.h / 2) * sourceHeight;

  target.save();
  target.imageSmoothingEnabled = true;
  target.imageSmoothingQuality = "high";
  target.clearRect(0, 0, targetWidth, targetHeight);

  // Scale covers the preview case, where the render is proxy-sized but the
  // target is drawn at whatever size the screen needs.
  const scale = targetWidth / (crop.w * sourceWidth);

  target.translate(targetWidth / 2, targetHeight / 2);
  target.scale(scale, scale);
  target.rotate((-crop.angle * Math.PI) / 180);
  target.translate(-centreX, -centreY);
  target.drawImage(source, 0, 0, sourceWidth, sourceHeight);
  target.restore();
}
