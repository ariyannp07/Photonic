import { describe, expect, it } from "vitest";
import {
  angleFromDrag,
  formatAngle,
  MAX_ANGLE,
  PIXELS_PER_DEGREE,
  rulerOffset,
} from "./straighten";
import { constrainCrop } from "./crop";
import type { Crop } from "../types";

describe("angleFromDrag", () => {
  it("does nothing until you move", () => {
    expect(angleFromDrag(0, 0, "horizontal")).toBe(0);
    expect(angleFromDrag(3.2, 0, "vertical")).toBe(3.2);
  });

  it("is geared for tenths of a degree, not whole turns", () => {
    // The correction this control exists for is small. A nudge should be a
    // nudge, or levelling a horizon becomes a game of overshooting.
    const nudged = Math.abs(angleFromDrag(0, 10, "horizontal"));
    expect(nudged).toBeGreaterThan(0.05);
    expect(nudged).toBeLessThan(1);
  });

  it("gives the two rails opposite senses, so each follows its own edge", () => {
    // Pull the bottom rail right and the bottom of the frame goes right; pull
    // the side rail down and the right edge goes down. Same rotation felt from
    // two different edges.
    expect(Math.sign(angleFromDrag(0, 50, "horizontal"))).toBe(
      -Math.sign(angleFromDrag(0, 50, "vertical")),
    );
  });

  it("accumulates from where the drag started, not from zero", () => {
    const step = 100 / PIXELS_PER_DEGREE;
    expect(angleFromDrag(5, 100, "vertical")).toBeCloseTo(5 + step, 9);
    expect(angleFromDrag(-5, 100, "vertical")).toBeCloseTo(-5 + step, 9);
  });

  it("stops at the ends rather than wrapping round", () => {
    expect(angleFromDrag(40, 100000, "vertical")).toBe(MAX_ANGLE);
    expect(angleFromDrag(-40, -100000, "vertical")).toBe(-MAX_ANGLE);
    expect(angleFromDrag(0, 100000, "horizontal")).toBe(-MAX_ANGLE);
  });

  it("reverses cleanly, so dragging back undoes the drag out", () => {
    const out = angleFromDrag(0, 120, "horizontal");
    expect(angleFromDrag(out, -120, "horizontal")).toBeCloseTo(0, 9);
  });
});

describe("rulerOffset", () => {
  it("sits still at zero", () => {
    expect(rulerOffset(0, "horizontal")).toBe(0);
    expect(rulerOffset(0, "vertical")).toBe(0);
  });

  it("moves the scale opposite the picture, the way a ruler does", () => {
    expect(rulerOffset(1, "horizontal")).toBeCloseTo(-PIXELS_PER_DEGREE, 9);
    expect(rulerOffset(1, "vertical")).toBeCloseTo(PIXELS_PER_DEGREE, 9);
  });

  it("tracks the drag one-for-one, so the ticks stay under your finger", () => {
    // Whatever the drag does to the angle, the ruler must move exactly as far
    // as the pointer did — otherwise the scale slides out from under you.
    for (const axis of ["horizontal", "vertical"] as const) {
      const moved = angleFromDrag(0, 60, axis);
      expect(rulerOffset(moved, axis)).toBeCloseTo(60, 6);
    }
  });
});

describe("straightening is reversible", () => {
  const ASPECT = 7752 / 5178;
  const base: Crop = { x: 0, y: 0, w: 1, h: 1, angle: 0, turns: 0 };

  it("compounds if each angle is fitted against the last fitted result", () => {
    // The hazard the viewer's remembered framing exists to avoid. Fitting an
    // already-shrunken rectangle takes another bite every time, so a wobble
    // out to 10° and back to level silently costs a fifth of the picture.
    let crop = base;
    for (const angle of [4, 8, 10, 6, 2, 0]) {
      crop = constrainCrop({ ...crop, angle }, ASPECT);
    }

    expect(crop.angle).toBe(0);
    expect(crop.w).toBeLessThan(0.85);
  });

  it("returns to exactly the original framing when fitted against the intent", () => {
    let crop = base;
    for (const angle of [4, 8, 10, 6, 2, 0]) {
      // Always from the remembered rectangle, never from the last result.
      crop = constrainCrop({ ...base, angle }, ASPECT);
    }

    expect(crop.angle).toBe(0);
    expect(crop.w).toBeCloseTo(1, 9);
    expect(crop.h).toBeCloseTo(1, 9);
    expect(crop.x).toBeCloseTo(0, 9);
    expect(crop.y).toBeCloseTo(0, 9);
  });

  it("still shrinks while the picture is actually tilted", () => {
    // Reversible is not the same as free: at 10° the corners genuinely do not
    // fit, and the crop must give way.
    expect(constrainCrop({ ...base, angle: 10 }, ASPECT).w).toBeLessThan(1);
  });
});

describe("formatAngle", () => {
  it("says Level rather than 0.0°", () => {
    expect(formatAngle(0)).toBe("Level");
    expect(formatAngle(0.02)).toBe("Level");
    expect(formatAngle(-0.02)).toBe("Level");
  });

  it("shows a tenth of a degree, with the sign spelled out", () => {
    expect(formatAngle(2.34)).toBe("+2.3°");
    expect(formatAngle(-2.34)).toBe("−2.3°");
  });
});
