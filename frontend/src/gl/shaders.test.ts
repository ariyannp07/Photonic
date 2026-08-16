import { describe, expect, it } from "vitest";
import { maskKindCode, MAX_MASKS } from "./shaders";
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
