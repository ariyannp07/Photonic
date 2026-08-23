import { describe, expect, it } from "vitest";
import { analyseTone, halfToFloat, MAX_SAMPLES, readTone } from "./photoTone";
import type { ProxyImage } from "./types";

/** Standard float32 to float16 conversion, used only to build fixtures. */
function floatToHalf(value: number): number {
  const floats = new Float32Array(1);
  const ints = new Uint32Array(floats.buffer);
  floats[0] = value;
  const x = ints[0]!;

  let bits = (x >> 16) & 0x8000;
  let mantissa = (x >> 12) & 0x07ff;
  const exponent = (x >> 23) & 0xff;

  if (exponent < 103) return bits;
  if (exponent > 142) return bits | 0x7c00;
  if (exponent < 113) {
    mantissa |= 0x0800;
    return bits + (mantissa >> (114 - exponent));
  }
  bits |= ((exponent - 112) << 10) | (mantissa >> 1);
  return bits + (mantissa & 1);
}

/** A uniform image of one colour, which is all the statistics need. */
function flatImage(r: number, g: number, b: number, size = 40): ProxyImage {
  const pixels = new Uint16Array(size * size * 4);
  for (let pixel = 0; pixel < size * size; pixel++) {
    const offset = pixel * 4;
    pixels[offset] = floatToHalf(r);
    pixels[offset + 1] = floatToHalf(g);
    pixels[offset + 2] = floatToHalf(b);
    pixels[offset + 3] = floatToHalf(1);
  }
  return { width: size, height: size, pixels };
}

/** Half the pixels dark, half bright — a scene with real range in it. */
function splitImage(low: number, high: number, size = 40): ProxyImage {
  const pixels = new Uint16Array(size * size * 4);
  for (let pixel = 0; pixel < size * size; pixel++) {
    const offset = pixel * 4;
    const value = floatToHalf(pixel < (size * size) / 2 ? low : high);
    pixels[offset] = value;
    pixels[offset + 1] = value;
    pixels[offset + 2] = value;
    pixels[offset + 3] = floatToHalf(1);
  }
  return { width: size, height: size, pixels };
}

describe("halfToFloat", () => {
  it("decodes the values a proxy actually contains", () => {
    expect(halfToFloat(floatToHalf(0))).toBe(0);
    expect(halfToFloat(floatToHalf(1))).toBeCloseTo(1, 3);
    expect(halfToFloat(floatToHalf(0.5))).toBeCloseTo(0.5, 3);
    expect(halfToFloat(floatToHalf(0.125))).toBeCloseTo(0.125, 3);
  });

  it("keeps precision where the scene lives, near black", () => {
    expect(halfToFloat(floatToHalf(0.002))).toBeCloseTo(0.002, 5);
  });
});

describe("analyseTone", () => {
  it("reads a dark frame as dark and a bright one as bright", () => {
    const dark = readTone(analyseTone(flatImage(0.01, 0.01, 0.01)), 0);
    const bright = readTone(analyseTone(flatImage(0.9, 0.9, 0.9)), 0);

    expect(dark.dark).toBe(true);
    expect(dark.bright).toBe(false);
    expect(bright.bright).toBe(true);
    expect(bright.clipping).toBe(true);
    expect(bright.median).toBeGreaterThan(dark.median);
  });

  it("sees a flat frame as flat and a full-range one as not", () => {
    expect(readTone(analyseTone(flatImage(0.1, 0.1, 0.1)), 0).flat).toBe(true);
    expect(readTone(analyseTone(splitImage(0.0, 0.6)), 0).flat).toBe(false);
  });

  it("separates a grey frame from a coloured one", () => {
    expect(readTone(analyseTone(flatImage(0.2, 0.2, 0.2)), 0).drab).toBe(true);
    expect(readTone(analyseTone(flatImage(0.4, 0.1, 0.1)), 0).drab).toBe(false);
  });

  it("tells warm light from cold", () => {
    expect(readTone(analyseTone(flatImage(0.4, 0.2, 0.05)), 0).warm).toBe(true);
    expect(readTone(analyseTone(flatImage(0.05, 0.2, 0.4)), 0).cool).toBe(true);
    expect(readTone(analyseTone(flatImage(0.2, 0.2, 0.2)), 0).warm).toBe(false);
    expect(readTone(analyseTone(flatImage(0.2, 0.2, 0.2)), 0).cool).toBe(false);
  });

  it("ignores near-black pixels when judging colour", () => {
    // Pure black has no hue; counting it would make every night shot "drab".
    const stats = analyseTone(flatImage(0, 0, 0));
    expect(stats.saturation).toBe(0);
    expect(stats.warmth).toBe(0);
  });

  it("subsamples rather than walking every pixel of a 2400px proxy", () => {
    // Asserted by counting samples rather than by timing. A wall-clock
    // threshold looks equivalent and is not: this suite runs while the app may
    // be decoding a thousand RAWs on the same machine, and the test failed on
    // a busy laptop while the code was perfectly correct.
    const large = analyseTone(flatImage(0.2, 0.2, 0.2, 200));
    const small = analyseTone(flatImage(0.2, 0.2, 0.2, 40));

    expect(large.samples).toBeLessThanOrEqual(MAX_SAMPLES);
    expect(small.samples).toBe(40 * 40);
  });

  it("costs no more on a huge photo than on a merely large one", () => {
    // Four times the pixels, the same amount of work.
    const big = analyseTone(flatImage(0.2, 0.2, 0.2, 200));
    const bigger = analyseTone(flatImage(0.2, 0.2, 0.2, 400));

    expect(bigger.samples).toBeLessThanOrEqual(big.samples * 1.05 + 1);
  });
});

describe("readTone", () => {
  it("follows the exposure slider, so a lifted photo stops reading as dark", () => {
    const stats = analyseTone(flatImage(0.008, 0.008, 0.008));

    expect(readTone(stats, 0).dark).toBe(true);
    expect(readTone(stats, 2.5).dark).toBe(false);
    expect(readTone(stats, 2.5).median).toBeGreaterThan(readTone(stats, 0).median);
  });

  it("reports highlights as gone once exposure has pushed them there", () => {
    const stats = analyseTone(flatImage(0.3, 0.3, 0.3));

    expect(readTone(stats, 0).clipping).toBe(false);
    expect(readTone(stats, 3).clipping).toBe(true);
  });
});
