/**
 * Draggable crop rectangle drawn over the full frame.
 *
 * The rectangle is shown rotated over the upright photo rather than rotating
 * the photo underneath a level rectangle. It conveys the same thing with far
 * less machinery, and it keeps the photo itself unresampled while you frame.
 */

import { useCallback, useRef, useState } from "react";
import { constrainCrop, cropCorners } from "../gl/crop";
import type { Crop } from "../types";

type Handle = 0 | 1 | 2 | 3 | "move" | null;

interface CropOverlayProps {
  crop: Crop;
  imageAspect: number;
  lockedRatio: number | null;
  /** Denser guides while straightening: thirds are too far apart to judge a
   *  horizon against, and a level line is easiest to see against a near one. */
  fineGrid?: boolean;
  onChange: (crop: Crop) => void;
  onCommit: () => void;
}

/** Rotate a real-space offset by `degrees`. */
function rotate(x: number, y: number, degrees: number): { x: number; y: number } {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export function CropOverlay({
  crop,
  imageAspect,
  lockedRatio,
  fineGrid = false,
  onChange,
  onCommit,
}: CropOverlayProps) {
  const rootRef = useRef<SVGSVGElement>(null);
  const [handle, setHandle] = useState<Handle>(null);
  const startRef = useRef<{ crop: Crop; x: number; y: number } | null>(null);

  const toImage = useCallback((event: React.PointerEvent) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0.5, y: 0.5 };
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  }, []);

  const corners = cropCorners(crop, imageAspect);

  const begin = (which: Handle) => (event: React.PointerEvent) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = toImage(event);
    startRef.current = { crop, x: point.x, y: point.y };
    setHandle(which);
  };

  const move = (event: React.PointerEvent) => {
    const start = startRef.current;
    if (handle === null || start === null) return;
    const point = toImage(event);

    if (handle === "move") {
      const next = {
        ...start.crop,
        x: start.crop.x + (point.x - start.x),
        y: start.crop.y + (point.y - start.y),
      };
      // Clamp so the rectangle cannot be dragged out of the picture.
      onChange(constrainCrop(next, imageAspect));
      return;
    }

    // Resize about the opposite corner, which stays pinned.
    const anchor = cropCorners(start.crop, imageAspect)[(handle + 2) % 4]!;

    const dx = (point.x - anchor.x) * imageAspect;
    const dy = point.y - anchor.y;
    const local = rotate(dx, dy, -start.crop.angle);

    let width = Math.abs(local.x);
    let height = Math.abs(local.y);
    if (width < 0.02 * imageAspect || height < 0.02) return;

    if (lockedRatio !== null) {
      // Honour the locked shape by taking whichever drag axis moved further.
      if (width / height > lockedRatio) height = width / lockedRatio;
      else width = height * lockedRatio;
    }

    const signX = Math.sign(local.x) || 1;
    const signY = Math.sign(local.y) || 1;
    const centreLocal = { x: (signX * width) / 2, y: (signY * height) / 2 };
    const centreOffset = rotate(centreLocal.x, centreLocal.y, start.crop.angle);

    const cx = anchor.x + centreOffset.x / imageAspect;
    const cy = anchor.y + centreOffset.y;

    const w = width / imageAspect;
    const h = height;
    onChange(constrainCrop({ ...start.crop, x: cx - w / 2, y: cy - h / 2, w, h }, imageAspect));
  };

  const end = () => {
    if (handle === null) return;
    setHandle(null);
    startRef.current = null;
    onCommit();
  };

  const points = corners.map((c) => `${c.x * 100},${c.y * 100}`).join(" ");
  // Thirds for framing; an eighth-grid while levelling, so there is always a
  // line close to the horizon to compare against.
  const fractions = fineGrid
    ? [1, 2, 3, 4, 5, 6, 7].map((n) => n / 8)
    : [1 / 3, 2 / 3];
  const guides = fractions.flatMap((t) => {
    const top = corners[0]!;
    const topRight = corners[1]!;
    const bottomRight = corners[2]!;
    const bottomLeft = corners[3]!;
    const lerp = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    });
    return [
      [lerp(top, topRight), lerp(bottomLeft, bottomRight)],
      [lerp(top, bottomLeft), lerp(topRight, bottomRight)],
    ];
  });

  return (
    <svg
      ref={rootRef}
      className="cropoverlay"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <defs>
        <mask id="crop-hole">
          <rect x="0" y="0" width="100" height="100" fill="white" />
          <polygon points={points} fill="black" />
        </mask>
      </defs>

      <rect x="0" y="0" width="100" height="100" className="cropoverlay__dim" mask="url(#crop-hole)" />

      {guides.map(([a, b], index) => (
        <line
          key={index}
          x1={a!.x * 100}
          y1={a!.y * 100}
          x2={b!.x * 100}
          y2={b!.y * 100}
          className={`cropoverlay__guide ${fineGrid ? "is-fine" : ""}`}
        />
      ))}

      <polygon
        points={points}
        className="cropoverlay__frame"
        onPointerDown={begin("move")}
      />

      {corners.map((corner, index) => (
        <circle
          key={index}
          cx={corner.x * 100}
          cy={corner.y * 100}
          r={1.5}
          className={`cropoverlay__handle ${handle === index ? "is-active" : ""}`}
          onPointerDown={begin(index as 0 | 1 | 2 | 3)}
        />
      ))}
    </svg>
  );
}
