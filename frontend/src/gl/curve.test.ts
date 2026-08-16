import { describe, expect, it } from "vitest";
import { buildCurveLUT, isIdentityCurve, LUT_SIZE } from "./curve";
import { identityCurve } from "../state/defaults";

const isMonotonic = (lut: Float32Array) =>
  lut.every((value, index) => index === 0 || value >= lut[index - 1]! - 1e-6);

describe("buildCurveLUT", () => {
  it("maps the identity curve to a straight ramp", () => {
    const lut = buildCurveLUT(identityCurve());

    expect(lut).toHaveLength(LUT_SIZE);
    expect(lut[0]).toBeCloseTo(0, 3);
    expect(lut[LUT_SIZE - 1]).toBeCloseTo(1, 3);
    expect(lut[128]).toBeCloseTo(128 / 255, 2);
  });

  it("stays inside 0..1", () => {
    const lut = buildCurveLUT([
      { x: 0, y: 0 },
      { x: 0.2, y: 0.9 },
      { x: 0.8, y: 0.05 },
      { x: 1, y: 1 },
    ]);

    expect(Math.min(...lut)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...lut)).toBeLessThanOrEqual(1);
  });

  it("does not overshoot between close handles", () => {
    // A Catmull-Rom spline bulges past the handles here, which shows up in the
    // image as a bright halo where a smooth roll was asked for.
    const lut = buildCurveLUT([
      { x: 0, y: 0 },
      { x: 0.48, y: 0.5 },
      { x: 0.52, y: 0.5 },
      { x: 1, y: 1 },
    ]);

    const middle = lut.slice(Math.floor(0.48 * LUT_SIZE), Math.ceil(0.52 * LUT_SIZE));
    expect(Math.max(...middle)).toBeLessThanOrEqual(0.5 + 1e-3);
    expect(isMonotonic(lut)).toBe(true);
  });

  it("keeps a rising curve monotonic", () => {
    const lut = buildCurveLUT([
      { x: 0, y: 0.05 },
      { x: 0.25, y: 0.18 },
      { x: 0.5, y: 0.62 },
      { x: 0.75, y: 0.8 },
      { x: 1, y: 0.97 },
    ]);

    expect(isMonotonic(lut)).toBe(true);
  });

  it("lifts blacks when the first handle is raised", () => {
    const lut = buildCurveLUT([
      { x: 0, y: 0.1 },
      { x: 0.5, y: 0.5 },
      { x: 1, y: 1 },
    ]);

    expect(lut[0]).toBeCloseTo(0.1, 2);
  });

  it("survives duplicate x values", () => {
    const lut = buildCurveLUT([
      { x: 0, y: 0 },
      { x: 0.5, y: 0.4 },
      { x: 0.5, y: 0.9 },
      { x: 1, y: 1 },
    ]);

    expect([...lut].every(Number.isFinite)).toBe(true);
  });

  it("falls back to identity when there are too few points", () => {
    const lut = buildCurveLUT([{ x: 0.5, y: 0.5 }]);

    expect(lut[0]).toBeCloseTo(0, 3);
    expect(lut[LUT_SIZE - 1]).toBeCloseTo(1, 3);
  });

  it("sorts unordered handles", () => {
    const sorted = buildCurveLUT([
      { x: 0, y: 0 },
      { x: 0.5, y: 0.7 },
      { x: 1, y: 1 },
    ]);
    const shuffled = buildCurveLUT([
      { x: 1, y: 1 },
      { x: 0, y: 0 },
      { x: 0.5, y: 0.7 },
    ]);

    expect([...shuffled]).toEqual([...sorted]);
  });
});

describe("isIdentityCurve", () => {
  it("recognises the default curve", () => {
    expect(isIdentityCurve(identityCurve())).toBe(true);
  });

  it("rejects a moved curve", () => {
    expect(isIdentityCurve([{ x: 0, y: 0 }, { x: 0.5, y: 0.6 }, { x: 1, y: 1 }])).toBe(false);
  });
});
