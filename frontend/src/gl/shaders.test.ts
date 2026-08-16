import { describe, expect, it } from "vitest";
import { maskKindCode, MAX_MASKS, POINT_FRAGMENT_SHADER } from "./shaders";
import { createMask } from "../state/defaults";

describe("maskKindCode", () => {
  it("maps every geometry the UI can create", () => {
    // Regression: "full" was unmapped and fell through to the brush branch,
    // which sampled an empty texture. The mask rendered as a no-op, with no
    // error in the console and no GL error to catch it.
    for (const kind of ["radial", "linear", "brush", "full"] as const) {
      expect(() => maskKindCode(createMask(kind).geometry.kind)).not.toThrow();
    }
  });

  it("gives each geometry a distinct code", () => {
    const codes = ["radial", "linear", "brush", "full"].map(maskKindCode);

    expect(new Set(codes).size).toBe(codes.length);
  });

  it("throws on an unknown geometry rather than silently doing nothing", () => {
    expect(() => maskKindCode("teleport")).toThrow(/unknown mask geometry/);
  });
});

describe("mask limits", () => {
  it("matches the backend's cap", () => {
    // MAX_MASKS is unrolled into the GLSL uniform array declarations; if the
    // backend allowed more, the extras would be silently dropped.
    expect(MAX_MASKS).toBe(8);
  });
});

describe("base curve and the source it is developing", () => {
  it("declares the uniform that says whether the source is already rendered", () => {
    expect(POINT_FRAGMENT_SHADER).toContain("uniform float uFinishedSource");
  });

  it("bypasses the filmic curve for an already-rendered source", () => {
    // Measured on DSCF0432: passing the camera JPEG through the RAW base curve
    // lands 52 levels brighter than the file the camera wrote (186.5 vs 134.2),
    // because BASELINE_GAIN exists to undo RAW headroom the JPEG never had.
    // Bypassing gives an exact round trip.
    const body = POINT_FRAGMENT_SHADER.slice(
      POINT_FRAGMENT_SHADER.indexOf("vec3 baseCurve"),
      POINT_FRAGMENT_SHADER.indexOf("vec3 applyContrast"),
    );

    expect(body).toContain("uFinishedSource");
    expect(body).toMatch(/mix\(\s*filmic\s*,/);
  });

  it("still applies the gain on the RAW path", () => {
    expect(POINT_FRAGMENT_SHADER).toContain("BASELINE_GAIN");
    expect(POINT_FRAGMENT_SHADER).toContain("const float BASELINE_GAIN = 3.5");
  });
});
