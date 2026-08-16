/**
 * Full-resolution export.
 *
 * The preview runs on a 2400px proxy, but the exported file has to come from
 * the full 40MP decode. Rather than maintaining a second implementation of the
 * pipeline on the server — where it would drift out of step with the shader —
 * the browser fetches the full-resolution image in tiles and runs *the same
 * renderer* over each one.
 *
 * Tiles arrive with a halo of real neighbouring pixels so that clarity,
 * sharpening and denoise read true surroundings at the seams. Only the core of
 * each rendered tile is copied into the output canvas; the halo is discarded.
 */

import { api } from "../api";
import { cropOutputSize, cropSourceBounds, drawCropped, isFullFrame } from "./crop";
import { Renderer, type TilePlacement } from "./renderer";
import type { Edit } from "../types";

const REFERENCE_LONG_EDGE = 2400;
export const EXPORT_QUALITY = 0.95;

export interface TileBlock {
  /** Full block dimensions, halo included. */
  width: number;
  height: number;
  /** Where the tile's core starts inside the block. */
  coreX: number;
  coreY: number;
}

/**
 * Where a tile's pixel block sits inside the whole photograph, in image UV.
 *
 * The block includes its halo, so the origin is the halo's top-left corner —
 * `col * tileSize` is where the *core* begins, and the halo extends `coreX`
 * pixels to the left of it. Getting this wrong makes every tile evaluate mask
 * geometry as though it were the entire image, which shows up as bands along
 * the tile boundaries of the exported file.
 */
export function tilePlacement(
  col: number,
  row: number,
  tileSize: number,
  block: TileBlock,
  imageWidth: number,
  imageHeight: number,
): TilePlacement {
  return {
    offsetX: (col * tileSize - block.coreX) / imageWidth,
    offsetY: (row * tileSize - block.coreY) / imageHeight,
    scaleX: block.width / imageWidth,
    scaleY: block.height / imageHeight,
  };
}

export interface ExportProgress {
  tile: number;
  tiles: number;
  phase: "decoding" | "rendering" | "encoding" | "saving";
}

export class ExportError extends Error {}

/**
 * Render `edit` at full resolution and write the result to disk.
 *
 * Uses its own offscreen canvas and Renderer so the on-screen preview keeps its
 * textures and does not flicker while a long export runs.
 */
export async function exportFullResolution(
  imageId: string,
  edit: Edit,
  options: {
    overwrite?: boolean;
    destination?: string;
    onProgress?: (progress: ExportProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const { overwrite = false, onProgress, signal } = options;
  const report = (phase: ExportProgress["phase"], tile: number, tiles: number) =>
    onProgress?.({ phase, tile, tiles });

  report("decoding", 0, 1);
  const info = await api.fullresInfo(imageId, edit.source);

  // A crop only needs the tiles it can actually see. On a tight crop that is a
  // small fraction of them, which is most of the export time saved.
  const cropped = !isFullFrame(edit.crop);
  const bounds = cropped
    ? cropSourceBounds(edit.crop, info.width, info.height)
    : { left: 0, top: 0, right: info.width, bottom: info.height };

  const neededTile = (col: number, row: number) => {
    const x0 = col * info.tileSize;
    const y0 = row * info.tileSize;
    return (
      x0 < bounds.right &&
      x0 + info.tileSize > bounds.left &&
      y0 < bounds.bottom &&
      y0 + info.tileSize > bounds.top
    );
  };

  const schedule: { col: number; row: number }[] = [];
  for (let row = 0; row < info.rows; row++) {
    for (let col = 0; col < info.cols; col++) {
      if (neededTile(col, row)) schedule.push({ col, row });
    }
  }
  const tiles = schedule.length;

  const output = document.createElement("canvas");
  output.width = info.width;
  output.height = info.height;
  const ctx = output.getContext("2d", { willReadFrequently: false });
  if (!ctx) throw new ExportError("could not create the output canvas");

  const glCanvas = document.createElement("canvas");
  const renderer = new Renderer(glCanvas);

  // Neighbourhood effects are authored against the 2400px proxy; at full size
  // their radii must grow by the same factor or sharpening all but disappears.
  const radiusScale = Math.max(info.width, info.height) / REFERENCE_LONG_EDGE;

  try {
    let index = 0;
    {
      for (const { col, row } of schedule) {
        if (signal?.aborted) throw new ExportError("export cancelled");

        index += 1;
        report("rendering", index, tiles);

        const tile = await api.fullresTile(imageId, col, row, edit.source);
        renderer.setSource(tile.pixels, tile.width, tile.height);

        // Tell the shader where this block sits in the whole photograph. The
        // block includes its halo, so the offset is the halo's top-left corner,
        // not the tile's. Without this every tile evaluates mask geometry, the
        // vignette and grain as though it were the entire image, and the tile
        // boundaries appear as bands across the export.
        renderer.render(edit, {
          radiusScale,
          flipSource: true,
          imageAspect: info.width / info.height,
          placement: tilePlacement(col, row, info.tileSize, tile, info.width, info.height),
        });

        // The GL canvas holds the tile with its halo; copy across only the core.
        ctx.drawImage(
          glCanvas,
          tile.coreX,
          tile.coreY,
          tile.coreW,
          tile.coreH,
          col * info.tileSize,
          row * info.tileSize,
          tile.coreW,
          tile.coreH,
        );

        // Yield so the UI can paint progress between tiles.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    report("encoding", tiles, tiles);

    // Crop last, out of the fully rendered full-resolution frame. Every output
    // pixel therefore comes from a real sensor pixel — a crop to half the width
    // of a 40MP frame is a genuine 10MP file, not an upscale of a preview.
    let encodeFrom: HTMLCanvasElement = output;
    if (cropped) {
      const size = cropOutputSize(edit.crop, info.width, info.height);
      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = size.width;
      cropCanvas.height = size.height;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) throw new ExportError("could not create the crop canvas");

      drawCropped(output, edit.crop, info.width, info.height, cropCtx, size.width, size.height);
      encodeFrom = cropCanvas;
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      encodeFrom.toBlob(resolve, "image/jpeg", EXPORT_QUALITY),
    );
    if (!blob) throw new ExportError("could not encode the exported JPEG");

    report("saving", tiles, tiles);
    const result = await api.export(imageId, blob, overwrite, options.destination ?? "");
    return result.path;
  } finally {
    renderer.dispose();
    output.width = 0;
    output.height = 0;
  }
}
