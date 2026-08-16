/**
 * The image, plus direct manipulation of the selected mask.
 *
 * Masks are dragged on the photo rather than dialled in with numbers, because
 * "put the bright part here" is a spatial thought. Geometry is stored in
 * normalized coordinates, so the same handles describe the mask at preview size
 * and at full export resolution.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { CropOverlay } from "./CropOverlay";
import { StraightenRails } from "./StraightenRails";
import { constrainCrop, isFullFrame, previewFraming } from "../gl/crop";
import type { Crop, Edit, Mask } from "../types";

type DragTarget = "move" | "radius-x" | "radius-y" | "rotate" | `poly-${number}` | null;

interface ViewerProps {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  imageId: string | null;
  edit: Edit;
  selectedMask: Mask | null;
  showOriginal: boolean;
  compareMode: "none" | "sooc";
  zoom: number;
  busy: string | null;
  /** An image decode is in flight, so the canvas holds a stale frame. */
  loading: boolean;
  /** Canvas holding the cropped result; shown instead of the full render. */
  cropCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  cropMode: boolean;
  imageAspect: number;
  lockedRatio: number | null;
  onChange: (edit: Edit, label: string) => void;
  onCommit: () => void;
  onCropChange: (crop: Crop) => void;
}

export function Viewer({
  canvasRef,
  imageId,
  edit,
  selectedMask,
  showOriginal,
  compareMode,
  zoom,
  busy,
  loading,
  cropCanvasRef,
  cropMode,
  imageAspect,
  lockedRatio,
  onChange,
  onCommit,
  onCropChange,
}: ViewerProps) {
  // Outside crop mode the viewer shows the cropped result; inside it, the whole
  // frame, so there is something to drag the rectangle around in. Either way a
  // rotated photo comes off the 2D canvas, which is where the turn is applied.
  const showCropped = !isFullFrame(previewFraming(edit.crop, cropMode));
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragTarget>(null);
  // A rail is being dragged: worth a denser grid to judge the horizon against.
  const [straightening, setStraightening] = useState(false);

  /**
   * The rectangle the photographer actually asked for.
   *
   * Straightening shrinks the crop to keep its corners inside the picture, so
   * naively feeding each new angle the *previous* shrunken rectangle compounds:
   * sweep out to 10° and back to level and you are left permanently cropped to
   * 80%, with no way to tell that anything was taken. Every angle is therefore
   * fitted against this remembered framing rather than against the last frame
   * of the drag, which makes levelling completely reversible.
   */
  const framingRef = useRef<Crop>(edit.crop);

  // Re-baseline when crop mode opens: that is the framing on the table.
  useEffect(() => {
    if (cropMode) framingRef.current = edit.crop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cropMode]);

  const toNormalized = useCallback((event: React.PointerEvent) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0.5, y: 0.5 };
    return {
      x: Math.min(Math.max((event.clientX - rect.left) / rect.width, -0.5), 1.5),
      y: Math.min(Math.max((event.clientY - rect.top) / rect.height, -0.5), 1.5),
    };
  }, []);

  const handleMove = (event: React.PointerEvent) => {
    if (!drag || !selectedMask) return;
    const point = toNormalized(event);
    const geometry = selectedMask.geometry;

    if (typeof drag === "string" && drag.startsWith("poly-")) {
      if (geometry.kind !== "polygon") return;
      const index = Number(drag.slice(5));
      const points = geometry.points.map((existing, i) =>
        i === index ? { x: point.x, y: point.y } : existing,
      );
      onChange(patchGeometry(edit, selectedMask.id, { ...geometry, points }), "mask.polygon");
      return;
    }

    if (geometry.kind === "radial") {
      if (drag === "move") {
        onChange(
          patchGeometry(edit, selectedMask.id, { ...geometry, cx: point.x, cy: point.y }),
          "mask.move",
        );
      } else if (drag === "radius-x") {
        onChange(
          patchGeometry(edit, selectedMask.id, {
            ...geometry,
            rx: Math.max(0.02, Math.abs(point.x - geometry.cx)),
          }),
          "mask.size",
        );
      } else if (drag === "radius-y") {
        onChange(
          patchGeometry(edit, selectedMask.id, {
            ...geometry,
            ry: Math.max(0.02, Math.abs(point.y - geometry.cy)),
          }),
          "mask.size",
        );
      }
    } else if (geometry.kind === "linear") {
      if (drag === "move") {
        onChange(
          patchGeometry(edit, selectedMask.id, { ...geometry, x: point.x, y: point.y }),
          "mask.move",
        );
      } else if (drag === "rotate") {
        const angle = (Math.atan2(point.x - geometry.x, point.y - geometry.y) * 180) / Math.PI;
        onChange(patchGeometry(edit, selectedMask.id, { ...geometry, angle }), "mask.angle");
      } else if (drag === "radius-y") {
        const distance = Math.hypot(point.x - geometry.x, point.y - geometry.y);
        onChange(
          patchGeometry(edit, selectedMask.id, { ...geometry, width: Math.max(0.02, distance * 2) }),
          "mask.width",
        );
      }
    }
  };

  const endDrag = () => {
    if (!drag) return;
    setDrag(null);
    onCommit();
  };

  const startDrag = (target: DragTarget) => (event: React.PointerEvent) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag(target);
  };

  return (
    <div className="viewer">
      <div
        ref={surfaceRef}
        className="viewer__surface"
        style={{ transform: `scale(${zoom})` }}
        onPointerMove={handleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {/* Both canvases stay mounted — unmounting the GL one would drop its
            context and every texture with it. Only one is ever in the layout,
            so the surface takes the shape of whichever is on show. */}
        <canvas
          ref={canvasRef}
          className={`viewer__canvas ${showCropped ? "is-inactive" : ""} ${loading ? "is-loading" : ""}`}
        />
        <canvas
          ref={cropCanvasRef}
          className={`viewer__canvas ${showCropped ? "" : "is-inactive"} ${loading ? "is-loading" : ""}`}
        />

        {/* While the RAW decodes, show the embedded thumbnail in its place.
            The decode takes over a second and cannot be made much faster, but
            an immediate low-resolution version of the right photo makes the
            switch feel instant instead of blank. */}
        {loading && imageId && (
          <img className="viewer__placeholder" src={api.thumbUrl(imageId)} alt="" aria-hidden />
        )}

        {showOriginal && imageId && (
          <div className="viewer__overlay-label">Original</div>
        )}

        {compareMode === "sooc" && imageId && (
          <>
            <img className="viewer__compare" src={api.soocUrl(imageId)} alt="Camera JPEG" />
            <div className="viewer__overlay-label">Camera JPEG</div>
          </>
        )}

        {/* Say so permanently, not just while comparing: which original a
            photo is built on changes what every slider below is acting on. */}
        {edit.source === "jpeg" && compareMode !== "sooc" && !cropMode && (
          <div className="viewer__overlay-label viewer__overlay-label--quiet">
            Built on the camera JPEG
          </div>
        )}

        {cropMode && !loading && (
          <>
            <CropOverlay
              crop={edit.crop}
              imageAspect={imageAspect}
              lockedRatio={lockedRatio}
              fineGrid={straightening}
              onChange={(crop) => {
                // Dragging the rectangle *is* a new statement of intent.
                framingRef.current = crop;
                onCropChange(crop);
              }}
              onCommit={onCommit}
            />
            <StraightenRails
              angle={edit.crop.angle}
              onChange={(angle) =>
                onCropChange(constrainCrop({ ...framingRef.current, angle }, imageAspect))
              }
              onCommit={onCommit}
              onDraggingChange={setStraightening}
            />
          </>
        )}

        {selectedMask && !showOriginal && !cropMode && (
          <svg
            className={`viewer__handles ${selectedMask.geometry.kind === "polygon" ? "is-drawing" : ""}`}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            onPointerDown={(event) => {
              // Clicking empty space while an outline is selected adds a point,
              // so tracing a shape is just clicking round it.
              if (selectedMask.geometry.kind !== "polygon") return;
              if (event.target !== event.currentTarget) return;
              const point = toNormalized(event);
              const points = [...selectedMask.geometry.points, point].slice(0, 24);
              onChange(
                patchGeometry(edit, selectedMask.id, { ...selectedMask.geometry, points }),
                "mask.polygon.add",
              );
              onCommit();
            }}
          >
            <MaskHandles mask={selectedMask} onStart={startDrag} />
          </svg>
        )}
      </div>

      {busy && <div className="viewer__busy">{busy}</div>}
      {!imageId && <div className="viewer__empty">Select a photo below to start editing</div>}
    </div>
  );
}

function patchGeometry(edit: Edit, maskId: string, geometry: Mask["geometry"]): Edit {
  return {
    ...edit,
    masks: edit.masks.map((mask) => (mask.id === maskId ? { ...mask, geometry } : mask)),
  };
}

interface HandlesProps {
  mask: Mask;
  onStart: (target: DragTarget) => (event: React.PointerEvent) => void;
}

function MaskHandles({ mask, onStart }: HandlesProps) {
  const geometry = mask.geometry;

  if (geometry.kind === "radial") {
    const cx = geometry.cx * 100;
    const cy = geometry.cy * 100;
    return (
      <g>
        <ellipse
          cx={cx}
          cy={cy}
          rx={geometry.rx * 100}
          ry={geometry.ry * 100}
          className="handle__outline"
        />
        <circle cx={cx} cy={cy} r={1.6} className="handle__grip" onPointerDown={onStart("move")} />
        <circle
          cx={cx + geometry.rx * 100}
          cy={cy}
          r={1.3}
          className="handle__grip"
          onPointerDown={onStart("radius-x")}
        />
        <circle
          cx={cx}
          cy={cy + geometry.ry * 100}
          r={1.3}
          className="handle__grip"
          onPointerDown={onStart("radius-y")}
        />
      </g>
    );
  }

  if (geometry.kind === "polygon") {
    const points = geometry.points;
    if (points.length === 0) return null;

    const path = points.map((point) => `${point.x * 100},${point.y * 100}`).join(" ");
    return (
      <g>
        {points.length >= 3 ? (
          <polygon points={path} className="handle__outline" />
        ) : (
          <polyline points={path} className="handle__outline handle__outline--faint" />
        )}
        {points.map((point, index) => (
          <circle
            key={index}
            cx={point.x * 100}
            cy={point.y * 100}
            r={1.3}
            className="handle__grip"
            onPointerDown={onStart(`poly-${index}` as DragTarget)}
          />
        ))}
      </g>
    );
  }

  if (geometry.kind === "linear") {
    const x = geometry.x * 100;
    const y = geometry.y * 100;
    const radians = (geometry.angle * Math.PI) / 180;
    // The gradient's edge runs perpendicular to its direction.
    const dx = Math.cos(radians) * 70;
    const dy = -Math.sin(radians) * 70;
    const nx = Math.sin(radians) * geometry.width * 50;
    const ny = Math.cos(radians) * geometry.width * 50;

    return (
      <g>
        <line x1={x - dx} y1={y - dy} x2={x + dx} y2={y + dy} className="handle__outline" />
        <line
          x1={x - dx + nx}
          y1={y - dy + ny}
          x2={x + dx + nx}
          y2={y + dy + ny}
          className="handle__outline handle__outline--faint"
        />
        <line
          x1={x - dx - nx}
          y1={y - dy - ny}
          x2={x + dx - nx}
          y2={y + dy - ny}
          className="handle__outline handle__outline--faint"
        />
        <circle cx={x} cy={y} r={1.6} className="handle__grip" onPointerDown={onStart("move")} />
        <circle
          cx={x + nx}
          cy={y + ny}
          r={1.3}
          className="handle__grip"
          onPointerDown={onStart("radius-y")}
        />
        <circle
          cx={x + Math.sin(radians) * 12}
          cy={y + Math.cos(radians) * 12}
          r={1.3}
          className="handle__grip handle__grip--rotate"
          onPointerDown={onStart("rotate")}
        />
      </g>
    );
  }

  return null;
}
