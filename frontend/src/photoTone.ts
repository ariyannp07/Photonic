/**
 * What this photograph actually looks like.
 *
 * A handful of numbers describing one image — how dark it is, whether the
 * highlights are gone, how much colour is in it. Cheap enough to run the moment
 * a photo opens, and the only reason it exists is so the chat suggestions can
 * be about the picture in front of you rather than a canned list.
 *
 * The transform from sensor values to something we can reason about mirrors the
 * shader exactly (`baseCurve` then `toDisplay`, the same pair the renderer uses
 * to decide what "the highlights" means for a luminance mask). If the two ever
 * drift, this module is describing an image nobody is looking at.
 */

import type { ProxyImage } from "./types";

const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;

/** Keep in step with BASELINE_GAIN in gl/shaders.ts. */
const BASELINE_GAIN = 3.5;

/** Enough samples for stable percentiles, few enough to be unnoticeable. */
export const MAX_SAMPLES = 20000;

/** Below this a pixel is too near black for its hue to mean anything. */
const CHROMA_FLOOR = 1e-3;

/** Decode one IEEE half-float. The proxy arrives as raw float16 for the GPU. */
export function halfToFloat(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x03ff;

  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : NaN;
  return sign * (fraction + 1024) * 2 ** (exponent - 25);
}

/** ACES filmic fit, matching `baseCurve` in the shader. */
function baseCurve(x: number): number {
  const v = Math.max(x * BASELINE_GAIN, 0);
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const d = 0.59;
  const e = 0.14;
  return Math.min(Math.max((v * (a * v + b)) / (v * (c * v + d) + e), 0), 1);
}

/** Linear to sRGB, matching `toDisplay` in the shader. */
function toDisplay(value: number): number {
  const v = Math.max(value, 0);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

export interface LumaPercentiles {
  p01: number;
  p10: number;
  p50: number;
  p90: number;
  p99: number;
}

export interface ToneStats {
  /** Scene luminance, still linear — exposure has not been applied yet. */
  linearLuma: LumaPercentiles;
  /** How many pixels were actually examined. Capped at MAX_SAMPLES however
   *  large the photo is, which is the property that keeps this cheap. */
  samples: number;
  /** Mean chroma as a fraction of the brightest channel, 0–1. */
  saturation: number;
  /** Red against blue: 1 is fully warm, −1 fully cold, 0 neutral. */
  warmth: number;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(fraction * (sorted.length - 1))));
  return sorted[index]!;
}

/**
 * Measure a decoded proxy.
 *
 * Deliberately reads the photograph as the camera gave it, not as currently
 * edited: `readTone` applies exposure afterwards, so the measurement is done
 * once per photo and the reading tracks the slider.
 */
export function analyseTone(proxy: ProxyImage): ToneStats {
  const pixelCount = proxy.width * proxy.height;
  const stride = Math.max(1, Math.floor(pixelCount / MAX_SAMPLES));

  const lumas: number[] = [];
  let saturationSum = 0;
  let saturationCount = 0;
  let redSum = 0;
  let blueSum = 0;

  for (let pixel = 0; pixel < pixelCount; pixel += stride) {
    const offset = pixel * 4;
    const r = halfToFloat(proxy.pixels[offset] ?? 0);
    const g = halfToFloat(proxy.pixels[offset + 1] ?? 0);
    const b = halfToFloat(proxy.pixels[offset + 2] ?? 0);

    lumas.push(LUMA_R * r + LUMA_G * g + LUMA_B * b);

    redSum += r;
    blueSum += b;

    const high = Math.max(r, g, b);
    if (high > CHROMA_FLOOR) {
      saturationSum += (high - Math.min(r, g, b)) / high;
      saturationCount += 1;
    }
  }

  lumas.sort((a, b) => a - b);

  return {
    samples: lumas.length,
    linearLuma: {
      p01: percentile(lumas, 0.01),
      p10: percentile(lumas, 0.1),
      p50: percentile(lumas, 0.5),
      p90: percentile(lumas, 0.9),
      p99: percentile(lumas, 0.99),
    },
    saturation: saturationCount === 0 ? 0 : saturationSum / saturationCount,
    warmth: redSum + blueSum < 1e-6 ? 0 : (redSum - blueSum) / (redSum + blueSum),
  };
}

/**
 * The same image judged in display terms. Thresholds are the point of this
 * type: each flag is a thing you might reasonably want to ask for.
 */
export interface ToneReading {
  median: number;
  spread: number;
  clipping: boolean;
  crushed: boolean;
  dark: boolean;
  bright: boolean;
  flat: boolean;
  drab: boolean;
  warm: boolean;
  cool: boolean;
}

export function readTone(stats: ToneStats, exposure: number): ToneReading {
  const gain = 2 ** exposure;
  const display = (linear: number) => toDisplay(baseCurve(linear * gain));

  const p01 = display(stats.linearLuma.p01);
  const p10 = display(stats.linearLuma.p10);
  const p50 = display(stats.linearLuma.p50);
  const p90 = display(stats.linearLuma.p90);
  const p99 = display(stats.linearLuma.p99);
  const spread = p90 - p10;

  return {
    median: p50,
    spread,
    clipping: p99 >= 0.97,
    crushed: p01 <= 0.02,
    dark: p50 < 0.28,
    bright: p50 > 0.72,
    flat: spread < 0.3,
    drab: stats.saturation < 0.1,
    warm: stats.warmth > 0.12,
    cool: stats.warmth < -0.12,
  };
}
