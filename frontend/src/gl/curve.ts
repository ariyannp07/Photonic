/** Tone-curve evaluation.
 *
 * The curve is turned into a 256-entry lookup table on the CPU and uploaded as
 * a texture, rather than solved per-pixel in the shader: it changes only when
 * the user drags a handle, but it would otherwise be recomputed for every one
 * of four million pixels, every frame.
 */

import type { CurvePoint } from "../types";

export const LUT_SIZE = 256;

/**
 * Monotone cubic interpolation (Fritsch–Carlson).
 *
 * A plain Catmull-Rom spline overshoots between closely-spaced handles, which
 * on a tone curve shows up as a bright halo where the user asked for a smooth
 * roll. Monotone interpolation cannot overshoot, so the curve only ever goes
 * the direction the handles do.
 */
export function buildCurveLUT(points: CurvePoint[]): Float32Array {
  const lut = new Float32Array(LUT_SIZE);

  const sorted = [...points].sort((a, b) => a.x - b.x);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const point of sorted) {
    // Duplicate x values make the slope calculation divide by zero.
    if (xs.length > 0 && Math.abs(point.x - xs[xs.length - 1]!) < 1e-6) continue;
    xs.push(point.x);
    ys.push(point.y);
  }

  if (xs.length < 2) {
    for (let i = 0; i < LUT_SIZE; i++) lut[i] = i / (LUT_SIZE - 1);
    return lut;
  }

  const n = xs.length;
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    slopes.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!));
  }

  const tangents: number[] = new Array(n).fill(0);
  tangents[0] = slopes[0]!;
  tangents[n - 1] = slopes[n - 2]!;
  for (let i = 1; i < n - 1; i++) {
    const prev = slopes[i - 1]!;
    const next = slopes[i]!;
    tangents[i] = prev * next <= 0 ? 0 : (prev + next) / 2;
  }

  // Clamp tangents to preserve monotonicity.
  for (let i = 0; i < n - 1; i++) {
    const slope = slopes[i]!;
    if (slope === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = tangents[i]! / slope;
    const b = tangents[i + 1]! / slope;
    const magnitude = Math.hypot(a, b);
    if (magnitude > 3) {
      const scale = 3 / magnitude;
      tangents[i] = scale * a * slope;
      tangents[i + 1] = scale * b * slope;
    }
  }

  let segment = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = i / (LUT_SIZE - 1);
    while (segment < n - 2 && x > xs[segment + 1]!) segment += 1;

    const x0 = xs[segment]!;
    const x1 = xs[segment + 1]!;
    const y0 = ys[segment]!;
    const y1 = ys[segment + 1]!;
    const h = x1 - x0;
    const t = Math.min(Math.max((x - x0) / h, 0), 1);

    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    const value =
      h00 * y0 + h10 * h * tangents[segment]! + h01 * y1 + h11 * h * tangents[segment + 1]!;
    lut[i] = Math.min(Math.max(value, 0), 1);
  }

  return lut;
}

/** True when the curve leaves the image untouched, so the pass can be skipped. */
export function isIdentityCurve(points: CurvePoint[]): boolean {
  return points.every((point) => Math.abs(point.x - point.y) < 1e-6);
}
