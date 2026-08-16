/**
 * Quarter-turn rotation.
 *
 * The invariant worth protecting is that rotating is free: it moves pixels
 * around, it never costs any, and it never quietly discards a crop you already
 * placed.
 */

import { describe, expect, it } from "vitest";
import {
  cropOutputSize,
  cropSourceBounds,
  drawCropped,
  FULL_FRAME,
  isFullFrame,
  previewFraming,
  rotateCrop,
  rotatedAspect,
  rotatedSize,
} from "./crop";
import type { Crop } from "../types";

/**
 * Enough of a 2D context to record the transform `drawCropped` builds.
 *
 * The geometry helpers can all be right while the canvas transform composes
 * them in the wrong order, and that mistake is invisible in any test that only
 * checks sizes — it shows up as a picture that is mirrored, or off the edge of
 * its own canvas. So this follows a source corner through the real transform
 * chain and asserts where it lands.
 */
class TransformRecorder {
  // [a c e / b d f], the affine matrix the canvas maintains.
  private matrix = [1, 0, 0, 1, 0, 0];
  private stack: number[][] = [];

  imageSmoothingEnabled = true;
  imageSmoothingQuality: ImageSmoothingQuality = "high";

  save() {
    this.stack.push([...this.matrix]);
  }

  restore() {
    this.matrix = this.stack.pop() ?? this.matrix;
  }

  /** The matrix in force when the image was drawn. `drawCropped` restores the
   *  context afterwards, so reading it at the end would give back identity —
   *  which happens to satisfy the unrotated case and quietly pass. */
  private drawMatrix: number[] | null = null;

  clearRect() {}

  drawImage() {
    this.drawMatrix = [...this.matrix];
  }

  private multiply(other: number[]) {
    const [a, b, c, d, e, f] = this.matrix as [number, number, number, number, number, number];
    const [A, B, C, D, E, F] = other as [number, number, number, number, number, number];
    this.matrix = [
      a * A + c * B,
      b * A + d * B,
      a * C + c * D,
      b * C + d * D,
      a * E + c * F + e,
      b * E + d * F + f,
    ];
  }

  translate(x: number, y: number) {
    this.multiply([1, 0, 0, 1, x, y]);
  }

  scale(x: number, y: number) {
    this.multiply([x, 0, 0, y, 0, 0]);
  }

  rotate(radians: number) {
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    this.multiply([cos, sin, -sin, cos, 0, 0]);
  }

  /** Where a point in source pixels ends up on the target canvas. */
  map(x: number, y: number): { x: number; y: number } {
    if (!this.drawMatrix) throw new Error("drawImage was never called");
    const [a, b, c, d, e, f] = this.drawMatrix as [number, number, number, number, number, number];
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  }
}

function place(crop: Crop, sourceWidth: number, sourceHeight: number) {
  const size = cropOutputSize(crop, sourceWidth, sourceHeight);
  const recorder = new TransformRecorder();

  drawCropped(
    {} as CanvasImageSource,
    crop,
    sourceWidth,
    sourceHeight,
    recorder as unknown as CanvasRenderingContext2D,
    size.width,
    size.height,
  );

  return { size, corner: (x: number, y: number) => recorder.map(x, y) };
}

// A Fujifilm X-T50 frame.
const SRC_W = 7752;
const SRC_H = 5178;

const crop = (over: Partial<Crop> = {}): Crop => ({ ...FULL_FRAME, ...over });

describe("rotatedSize", () => {
  it("swaps the sides on a quarter turn and restores them on a half", () => {
    expect(rotatedSize(SRC_W, SRC_H, 0)).toEqual({ width: SRC_W, height: SRC_H });
    expect(rotatedSize(SRC_W, SRC_H, 1)).toEqual({ width: SRC_H, height: SRC_W });
    expect(rotatedSize(SRC_W, SRC_H, 2)).toEqual({ width: SRC_W, height: SRC_H });
    expect(rotatedSize(SRC_W, SRC_H, 3)).toEqual({ width: SRC_H, height: SRC_W });
  });

  it("turns a landscape aspect into a portrait one", () => {
    expect(rotatedAspect(SRC_W, SRC_H, 0)).toBeGreaterThan(1);
    expect(rotatedAspect(SRC_W, SRC_H, 1)).toBeLessThan(1);
    expect(rotatedAspect(SRC_W, SRC_H, 1)).toBeCloseTo(1 / rotatedAspect(SRC_W, SRC_H, 0), 6);
  });
});

describe("cropOutputSize with rotation", () => {
  it("a turned full frame exports the same pixels, stood up", () => {
    const turned = cropOutputSize(crop({ turns: 1 }), SRC_W, SRC_H);

    expect(turned.width).toBe(SRC_H);
    expect(turned.height).toBe(SRC_W);
    // Rotation is a transpose. Not one pixel is lost.
    expect(turned.megapixels).toBeCloseTo(cropOutputSize(FULL_FRAME, SRC_W, SRC_H).megapixels, 6);
  });

  it("measures a crop against the turned frame, not the sensor", () => {
    const half = cropOutputSize(crop({ x: 0, y: 0, w: 0.5, h: 1, turns: 1 }), SRC_W, SRC_H);

    // Half the width of the *turned* frame, whose width is the sensor's height.
    expect(half.width).toBe(Math.round(SRC_H / 2));
    expect(half.height).toBe(SRC_W);
  });
});

describe("isFullFrame", () => {
  it("counts a rotated frame as changed, so the render path knows to run", () => {
    expect(isFullFrame(FULL_FRAME)).toBe(true);
    expect(isFullFrame(crop({ turns: 1 }))).toBe(false);
    expect(isFullFrame(crop({ turns: 2 }))).toBe(false);
  });
});

describe("rotateCrop", () => {
  it("four rights come back to where they started", () => {
    const start = crop({ x: 0.2, y: 0.1, w: 0.5, h: 0.4 });
    const round = rotateCrop(start, 4);

    expect(round.turns).toBe(0);
    expect(round.x).toBeCloseTo(start.x, 9);
    expect(round.y).toBeCloseTo(start.y, 9);
    expect(round.w).toBeCloseTo(start.w, 9);
    expect(round.h).toBeCloseTo(start.h, 9);
  });

  it("a left turn is three rights", () => {
    const start = crop({ x: 0.2, y: 0.1, w: 0.5, h: 0.4 });
    expect(rotateCrop(start, -1)).toEqual(rotateCrop(start, 3));
  });

  it("carries the crop with the picture instead of resetting it", () => {
    // A rectangle in the top-left, tall and narrow.
    const start = crop({ x: 0, y: 0, w: 0.25, h: 0.5 });
    const turned = rotateCrop(start, 1);

    // One turn clockwise puts the top-left corner at the top-right, and what
    // was tall is now wide.
    expect(turned.w).toBeCloseTo(0.5, 9);
    expect(turned.h).toBeCloseTo(0.25, 9);
    expect(turned.x).toBeCloseTo(0.5, 9);
    expect(turned.y).toBeCloseTo(0, 9);
  });

  it("keeps a full frame full", () => {
    const turned = rotateCrop(FULL_FRAME, 1);

    expect(turned.x).toBeCloseTo(0, 9);
    expect(turned.y).toBeCloseTo(0, 9);
    expect(turned.w).toBeCloseTo(1, 9);
    expect(turned.h).toBeCloseTo(1, 9);
    expect(turned.turns).toBe(1);
  });

  it("leaves straightening alone — the two angles are separate ideas", () => {
    expect(rotateCrop(crop({ angle: 2.5 }), 1).angle).toBe(2.5);
  });

  it("accumulates from whatever turn the photo is already on", () => {
    expect(rotateCrop(crop({ turns: 3 }), 1).turns).toBe(0);
    expect(rotateCrop(crop({ turns: 2 }), 3).turns).toBe(1);
  });
});

describe("drawCropped applies the turn", () => {
  const W = 400;
  const H = 300;

  it("leaves an unturned photo alone", () => {
    const { size, corner } = place(FULL_FRAME, W, H);

    expect(size).toMatchObject({ width: W, height: H });
    expect(corner(0, 0).x).toBeCloseTo(0, 6);
    expect(corner(0, 0).y).toBeCloseTo(0, 6);
    expect(corner(W, H).x).toBeCloseTo(W, 6);
    expect(corner(W, H).y).toBeCloseTo(H, 6);
  });

  it("turns clockwise: the top-left corner lands top-right", () => {
    const { size, corner } = place(crop({ turns: 1 }), W, H);

    expect(size).toMatchObject({ width: H, height: W });
    // Clockwise. Getting the direction wrong here is a photo lying on its
    // other side, which looks deliberate and is not.
    expect(corner(0, 0).x).toBeCloseTo(H, 6);
    expect(corner(0, 0).y).toBeCloseTo(0, 6);
    expect(corner(W, 0).x).toBeCloseTo(H, 6);
    expect(corner(W, 0).y).toBeCloseTo(W, 6);
  });

  it("turns anticlockwise: the top-left corner lands bottom-left", () => {
    const { size, corner } = place(crop({ turns: 3 }), W, H);

    expect(size).toMatchObject({ width: H, height: W });
    expect(corner(0, 0).x).toBeCloseTo(0, 6);
    expect(corner(0, 0).y).toBeCloseTo(W, 6);
  });

  it("half turn puts the top-left corner opposite", () => {
    const { size, corner } = place(crop({ turns: 2 }), W, H);

    expect(size).toMatchObject({ width: W, height: H });
    expect(corner(0, 0).x).toBeCloseTo(W, 6);
    expect(corner(0, 0).y).toBeCloseTo(H, 6);
  });

  it("fills the canvas exactly — no blank edge, nothing off the side", () => {
    for (const turns of [0, 1, 2, 3]) {
      const { size, corner } = place(crop({ turns }), W, H);
      const mapped = [corner(0, 0), corner(W, 0), corner(W, H), corner(0, H)];

      expect(Math.min(...mapped.map((p) => p.x))).toBeCloseTo(0, 6);
      expect(Math.min(...mapped.map((p) => p.y))).toBeCloseTo(0, 6);
      expect(Math.max(...mapped.map((p) => p.x))).toBeCloseTo(size.width, 6);
      expect(Math.max(...mapped.map((p) => p.y))).toBeCloseTo(size.height, 6);
    }
  });

  it("crops within the turned frame, at full source scale", () => {
    // The right half of a photo turned once is the top half of the sensor.
    const { size, corner } = place(crop({ x: 0.5, y: 0, w: 0.5, h: 1, turns: 1 }), W, H);

    expect(size).toMatchObject({ width: Math.round(H / 2), height: W });
    // The sensor's top edge (y = 0) should be off the left of this crop, and
    // its middle should sit at the crop's left edge.
    expect(corner(0, H / 2).x).toBeCloseTo(0, 6);
  });
});

describe("previewFraming", () => {
  it("shows the whole picture in crop mode, but already stood up", () => {
    const framing = previewFraming(crop({ x: 0.2, y: 0.2, w: 0.5, h: 0.5, turns: 1 }), true);

    expect(framing.turns).toBe(1);
    expect(framing.w).toBe(1);
    expect(framing.h).toBe(1);
    expect(isFullFrame(framing)).toBe(false);
  });

  it("shows the final framing outside crop mode", () => {
    const final = crop({ x: 0.2, y: 0.2, w: 0.5, h: 0.5, turns: 1 });
    expect(previewFraming(final, false)).toEqual(final);
  });

  it("stays on the GL canvas when there is nothing to do", () => {
    expect(isFullFrame(previewFraming(FULL_FRAME, true))).toBe(true);
    expect(isFullFrame(previewFraming(FULL_FRAME, false))).toBe(true);
  });
});

describe("cropSourceBounds with rotation", () => {
  it("a turned full frame still covers the whole sensor", () => {
    const bounds = cropSourceBounds(crop({ turns: 1 }), SRC_W, SRC_H);

    expect(bounds.left).toBeLessThanOrEqual(0);
    expect(bounds.top).toBeLessThanOrEqual(0);
    expect(bounds.right).toBeGreaterThanOrEqual(SRC_W);
    expect(bounds.bottom).toBeGreaterThanOrEqual(SRC_H);
  });

  it("reports bounds in sensor pixels, so export can still skip tiles", () => {
    // The left half of a frame turned one quarter clockwise is the *bottom*
    // half of the sensor. Getting this wrong renders the wrong tiles.
    const bounds = cropSourceBounds(crop({ x: 0, y: 0, w: 0.5, h: 1, turns: 1 }), SRC_W, SRC_H);

    expect(bounds.left).toBeLessThanOrEqual(0);
    expect(bounds.right).toBeGreaterThanOrEqual(SRC_W);
    expect(bounds.top).toBeGreaterThan(SRC_H * 0.4);
    expect(bounds.bottom).toBeGreaterThanOrEqual(SRC_H);
  });

  it("stays inside a plausible range for every turn", () => {
    for (const turns of [0, 1, 2, 3]) {
      const bounds = cropSourceBounds(crop({ x: 0.25, y: 0.25, w: 0.5, h: 0.5, turns }), SRC_W, SRC_H);

      expect(bounds.right - bounds.left).toBeGreaterThan(0);
      expect(bounds.bottom - bounds.top).toBeGreaterThan(0);
      expect(bounds.left).toBeGreaterThanOrEqual(-1);
      expect(bounds.top).toBeGreaterThanOrEqual(-1);
      expect(bounds.right).toBeLessThanOrEqual(SRC_W + 1);
      expect(bounds.bottom).toBeLessThanOrEqual(SRC_H + 1);
    }
  });
});
