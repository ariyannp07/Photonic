import { describe, expect, it } from "vitest";
import {
  constrainCrop,
  cropCorners,
  cropFitsInside,
  cropForAspect,
  cropOutputSize,
  cropSourceBounds,
  FULL_FRAME,
  isFullFrame,
} from "./crop";
import type { Crop } from "../types";

// A Fujifilm X-T50 frame.
const SRC_W = 7752;
const SRC_H = 5178;
const ASPECT = SRC_W / SRC_H;

const crop = (over: Partial<Crop> = {}): Crop => ({ ...FULL_FRAME, ...over });

describe("cropOutputSize", () => {
  it("full frame keeps every pixel", () => {
    const size = cropOutputSize(FULL_FRAME, SRC_W, SRC_H);

    expect(size.width).toBe(SRC_W);
    expect(size.height).toBe(SRC_H);
    expect(size.megapixels).toBeCloseTo(40.1, 1);
  });

  it("output comes from the source pixels the crop covers, not a rescale", () => {
    // The whole point of cropping 40MP: half the width is a real 3876px file.
    const size = cropOutputSize(crop({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), SRC_W, SRC_H);

    expect(size.width).toBe(3876);
    expect(size.height).toBe(2589);
    expect(size.megapixels).toBeCloseTo(10.0, 1);
  });

  it("a tight crop still clears 4MP on this sensor", () => {
    const size = cropOutputSize(crop({ x: 0.35, y: 0.35, w: 0.3, h: 0.3 }), SRC_W, SRC_H);

    expect(size.megapixels).toBeGreaterThan(3.5);
  });

  it("never reports a zero dimension", () => {
    const size = cropOutputSize(crop({ w: 0.00001, h: 0.00001 }), SRC_W, SRC_H);

    expect(size.width).toBeGreaterThanOrEqual(1);
    expect(size.height).toBeGreaterThanOrEqual(1);
  });
});

describe("isFullFrame", () => {
  it("recognises an untouched crop", () => {
    expect(isFullFrame(FULL_FRAME)).toBe(true);
  });

  it("a straighten alone counts as cropped", () => {
    expect(isFullFrame(crop({ angle: 2 }))).toBe(false);
  });
});

describe("cropCorners", () => {
  it("an unrotated crop has its own corners", () => {
    const corners = cropCorners(crop({ x: 0.2, y: 0.1, w: 0.5, h: 0.4 }), ASPECT);

    expect(corners[0]!.x).toBeCloseTo(0.2, 10);
    expect(corners[0]!.y).toBeCloseTo(0.1, 10);
    expect(corners[2]!.x).toBeCloseTo(0.7, 10);
    expect(corners[2]!.y).toBeCloseTo(0.5, 10);
  });

  it("rotation preserves the rectangle's real side lengths", () => {
    // Rotating in normalized space without correcting for aspect would shear
    // the rectangle on a non-square image.
    const source = crop({ x: 0.25, y: 0.25, w: 0.4, h: 0.4, angle: 30 });
    const corners = cropCorners(source, ASPECT);

    const side = (a: number, b: number) =>
      Math.hypot((corners[b]!.x - corners[a]!.x) * ASPECT, corners[b]!.y - corners[a]!.y);

    expect(side(0, 1)).toBeCloseTo(0.4 * ASPECT, 6);
    expect(side(1, 2)).toBeCloseTo(0.4, 6);
  });

  it("keeps the crop centred on rotation", () => {
    const source = crop({ x: 0.3, y: 0.3, w: 0.4, h: 0.4, angle: 17 });
    const corners = cropCorners(source, ASPECT);

    const cx = corners.reduce((sum, c) => sum + c.x, 0) / 4;
    const cy = corners.reduce((sum, c) => sum + c.y, 0) / 4;

    expect(cx).toBeCloseTo(0.5, 10);
    expect(cy).toBeCloseTo(0.5, 10);
  });
});

describe("cropFitsInside", () => {
  it("the full frame fits when unrotated", () => {
    expect(cropFitsInside(FULL_FRAME, ASPECT)).toBe(true);
  });

  it("the full frame does not fit once rotated", () => {
    expect(cropFitsInside(crop({ angle: 5 }), ASPECT)).toBe(false);
  });

  it("a small central crop tolerates rotation", () => {
    expect(cropFitsInside(crop({ x: 0.4, y: 0.4, w: 0.2, h: 0.2, angle: 20 }), ASPECT)).toBe(true);
  });
});

describe("constrainCrop", () => {
  it("leaves a valid crop alone", () => {
    const source = crop({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });

    expect(constrainCrop(source, ASPECT)).toEqual(source);
  });

  it("shrinks a straightened full frame until it fits", () => {
    // Otherwise straightening leaves blank wedges in the corners of the export.
    const result = constrainCrop(crop({ angle: 6 }), ASPECT);

    expect(cropFitsInside(result, ASPECT)).toBe(true);
    expect(result.w).toBeLessThan(1);
  });

  it("keeps the crop as large as it can", () => {
    const result = constrainCrop(crop({ angle: 3 }), ASPECT);

    expect(result.w).toBeGreaterThan(0.85);
  });

  it("preserves the aspect ratio while shrinking", () => {
    const source = crop({ w: 1, h: 1, angle: 8 });
    const result = constrainCrop(source, ASPECT);

    expect(result.w / result.h).toBeCloseTo(source.w / source.h, 6);
  });

  it("keeps the crop centred", () => {
    const result = constrainCrop(crop({ angle: 10 }), ASPECT);

    expect(result.x + result.w / 2).toBeCloseTo(0.5, 6);
    expect(result.y + result.h / 2).toBeCloseTo(0.5, 6);
  });

  it("rescues a crop whose centre has drifted outside the frame", () => {
    const result = constrainCrop(crop({ x: 1.4, y: -0.6, w: 0.3, h: 0.3 }), ASPECT);

    expect(cropFitsInside(result, ASPECT)).toBe(true);
  });

  it("survives a steep straighten", () => {
    const result = constrainCrop(crop({ angle: 45 }), ASPECT);

    expect(cropFitsInside(result, ASPECT)).toBe(true);
    expect(result.w).toBeGreaterThan(0);
  });
});

describe("cropForAspect", () => {
  it("1:1 gives a square in real pixels", () => {
    const square = cropForAspect(1, ASPECT, 0);
    const size = cropOutputSize(square, SRC_W, SRC_H);

    expect(size.width).toBeCloseTo(size.height, -1);
  });

  it("16:9 is wider than it is tall", () => {
    const wide = cropForAspect(16 / 9, ASPECT, 0);
    const size = cropOutputSize(wide, SRC_W, SRC_H);

    expect(size.width / size.height).toBeCloseTo(16 / 9, 1);
  });

  it("4:5 gives a portrait frame from a landscape photo", () => {
    const tall = cropForAspect(4 / 5, ASPECT, 0);
    const size = cropOutputSize(tall, SRC_W, SRC_H);

    expect(size.height).toBeGreaterThan(size.width);
    expect(size.width / size.height).toBeCloseTo(4 / 5, 1);
  });

  it("stays inside the frame", () => {
    for (const ratio of [1, 4 / 5, 3 / 2, 16 / 9]) {
      expect(cropFitsInside(cropForAspect(ratio, ASPECT, 0), ASPECT)).toBe(true);
    }
  });

  it("a 1:1 crop of this sensor still yields over 25MP", () => {
    const size = cropOutputSize(cropForAspect(1, ASPECT, 0), SRC_W, SRC_H);

    expect(size.megapixels).toBeGreaterThan(25);
  });

  it("respects a straighten angle", () => {
    const result = cropForAspect(1, ASPECT, 8);

    expect(result.angle).toBe(8);
    expect(cropFitsInside(result, ASPECT)).toBe(true);
  });
});

describe("cropSourceBounds", () => {
  it("full frame covers the whole image", () => {
    const bounds = cropSourceBounds(FULL_FRAME, SRC_W, SRC_H);

    expect(bounds.left).toBe(0);
    expect(bounds.top).toBe(0);
    expect(bounds.right).toBe(SRC_W);
    expect(bounds.bottom).toBe(SRC_H);
  });

  it("a centre crop covers only its own region", () => {
    const bounds = cropSourceBounds(crop({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), SRC_W, SRC_H);

    expect(bounds.left).toBe(Math.floor(0.25 * SRC_W));
    expect(bounds.right).toBe(Math.ceil(0.75 * SRC_W));
  });

  it("a rotated crop reports a box big enough to hold it", () => {
    const rotated = crop({ x: 0.3, y: 0.3, w: 0.4, h: 0.4, angle: 30 });
    const bounds = cropSourceBounds(rotated, SRC_W, SRC_H);

    for (const corner of cropCorners(rotated, ASPECT)) {
      expect(corner.x * SRC_W).toBeGreaterThanOrEqual(bounds.left - 1);
      expect(corner.x * SRC_W).toBeLessThanOrEqual(bounds.right + 1);
      expect(corner.y * SRC_H).toBeGreaterThanOrEqual(bounds.top - 1);
      expect(corner.y * SRC_H).toBeLessThanOrEqual(bounds.bottom + 1);
    }
  });

  it("lets a tight crop skip most of the frame", () => {
    // This is what makes exporting a tight crop fast: fewer tiles to render.
    const bounds = cropSourceBounds(crop({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 }), SRC_W, SRC_H);
    const area = (bounds.right - bounds.left) * (bounds.bottom - bounds.top);

    expect(area / (SRC_W * SRC_H)).toBeLessThan(0.06);
  });
});
