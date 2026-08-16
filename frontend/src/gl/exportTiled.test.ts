import { describe, expect, it } from "vitest";
import { tilePlacement } from "./exportTiled";
import { WHOLE_IMAGE } from "./renderer";

const TILE = 1024;
const HALO = 128;
const IMAGE_W = 7752;
const IMAGE_H = 5178;

/** The block the backend returns for a given tile, halo clipped at the edges. */
function blockFor(col: number, row: number) {
  const x0 = col * TILE;
  const y0 = row * TILE;
  const x1 = Math.min(x0 + TILE, IMAGE_W);
  const y1 = Math.min(y0 + TILE, IMAGE_H);
  const hx0 = Math.max(0, x0 - HALO);
  const hy0 = Math.max(0, y0 - HALO);
  const hx1 = Math.min(IMAGE_W, x1 + HALO);
  const hy1 = Math.min(IMAGE_H, y1 + HALO);
  return { width: hx1 - hx0, height: hy1 - hy0, coreX: x0 - hx0, coreY: y0 - hy0 };
}

const place = (col: number, row: number) =>
  tilePlacement(col, row, TILE, blockFor(col, row), IMAGE_W, IMAGE_H);

describe("tilePlacement", () => {
  it("puts the first tile at the origin", () => {
    // No halo to the left or above, so the block starts exactly at (0, 0).
    const p = place(0, 0);

    expect(p.offsetX).toBe(0);
    expect(p.offsetY).toBe(0);
  });

  it("accounts for the halo, not just the tile position", () => {
    // Regression: using col * tileSize alone ignores the halo extending to the
    // left of the core, which shifts every interior tile by 128px.
    const p = place(2, 3);

    expect(p.offsetX).toBeCloseTo((2 * TILE - HALO) / IMAGE_W, 10);
    expect(p.offsetY).toBeCloseTo((3 * TILE - HALO) / IMAGE_H, 10);
  });

  it("maps a tile's core to the same image position it occupies", () => {
    // The point of the transform: a pixel at the start of tile (3, 2)'s core
    // must land at image UV 3072/W, 2048/H no matter which tile renders it.
    const col = 3;
    const row = 2;
    const block = blockFor(col, row);
    const p = place(col, row);

    const coreLocalU = block.coreX / block.width;
    const coreLocalV = block.coreY / block.height;

    expect(p.offsetX + coreLocalU * p.scaleX).toBeCloseTo((col * TILE) / IMAGE_W, 10);
    expect(p.offsetY + coreLocalV * p.scaleY).toBeCloseTo((row * TILE) / IMAGE_H, 10);
  });

  it("keeps adjacent tiles continuous across their shared boundary", () => {
    // The seam test in image space: the last core pixel of one tile and the
    // first of the next must map to adjacent image UVs, or the boundary shows
    // as a band.
    const left = blockFor(2, 1);
    const right = blockFor(3, 1);
    const pl = place(2, 1);
    const pr = place(3, 1);

    const lastOfLeft = pl.offsetX + ((left.coreX + TILE) / left.width) * pl.scaleX;
    const firstOfRight = pr.offsetX + (right.coreX / right.width) * pr.scaleX;

    expect(lastOfLeft).toBeCloseTo(firstOfRight, 10);
  });

  it("covers the whole frame when scale and offset are combined", () => {
    const p = place(0, 0);
    const block = blockFor(0, 0);

    expect(p.scaleX).toBeCloseTo(block.width / IMAGE_W, 10);
    expect(p.scaleY).toBeCloseTo(block.height / IMAGE_H, 10);
  });

  it("handles the clipped tiles at the right and bottom edges", () => {
    const lastCol = Math.ceil(IMAGE_W / TILE) - 1;
    const lastRow = Math.ceil(IMAGE_H / TILE) - 1;
    const p = place(lastCol, lastRow);

    expect(p.offsetX + p.scaleX).toBeLessThanOrEqual(1 + 1e-9);
    expect(p.offsetY + p.scaleY).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("the preview's identity placement leaves geometry untouched", () => {
    expect(WHOLE_IMAGE).toEqual({ offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 });
  });
});
