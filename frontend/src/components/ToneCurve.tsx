/** Draggable tone curve.
 *
 * Renders the actual interpolated curve rather than straight lines between
 * handles, so what you drag is what the shader applies.
 */

import { useCallback, useRef, useState } from "react";
import { buildCurveLUT, LUT_SIZE } from "../gl/curve";
import type { CurvePoint } from "../types";

const SIZE = 220;
const HIT_RADIUS = 0.05;

interface ToneCurveProps {
  points: CurvePoint[];
  onChange: (points: CurvePoint[]) => void;
  onCommit: () => void;
}

export function ToneCurve({ points, onChange, onCommit }: ToneCurveProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);

  const toCurveSpace = useCallback((event: React.PointerEvent): CurvePoint => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1),
      y: Math.min(Math.max(1 - (event.clientY - rect.top) / rect.height, 0), 1),
    };
  }, []);

  const handleDown = (event: React.PointerEvent) => {
    const target = toCurveSpace(event);
    const index = points.findIndex(
      (point) => Math.hypot(point.x - target.x, point.y - target.y) < HIT_RADIUS,
    );

    if (index >= 0) {
      setDragging(index);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    // Adding a handle on empty space is how the curve gains detail.
    if (points.length < 16) {
      const next = [...points, target].sort((a, b) => a.x - b.x);
      onChange(next);
      setDragging(next.findIndex((point) => point === target));
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const handleMove = (event: React.PointerEvent) => {
    if (dragging === null) return;
    const target = toCurveSpace(event);
    const isEndpoint = dragging === 0 || dragging === points.length - 1;

    const next = points.map((point, index) =>
      index === dragging
        ? // Endpoints slide vertically only, so the curve always spans 0..1.
          { x: isEndpoint ? point.x : target.x, y: target.y }
        : point,
    );
    onChange(next);
  };

  const handleUp = () => {
    if (dragging === null) return;
    setDragging(null);
    onChange([...points].sort((a, b) => a.x - b.x));
    onCommit();
  };

  const removePoint = (event: React.MouseEvent, index: number) => {
    event.preventDefault();
    if (index === 0 || index === points.length - 1) return;
    onChange(points.filter((_, i) => i !== index));
    onCommit();
  };

  const lut = buildCurveLUT(points);
  const path = Array.from({ length: LUT_SIZE }, (_, i) => {
    const x = (i / (LUT_SIZE - 1)) * SIZE;
    const y = SIZE - (lut[i] ?? 0) * SIZE;
    return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");

  return (
    <div className="curve">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="curve__svg"
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        onPointerCancel={handleUp}
      >
        <rect x={0} y={0} width={SIZE} height={SIZE} className="curve__bg" />
        {[0.25, 0.5, 0.75].map((t) => (
          <g key={t}>
            <line x1={t * SIZE} y1={0} x2={t * SIZE} y2={SIZE} className="curve__grid" />
            <line x1={0} y1={t * SIZE} x2={SIZE} y2={t * SIZE} className="curve__grid" />
          </g>
        ))}
        <line x1={0} y1={SIZE} x2={SIZE} y2={0} className="curve__identity" />
        <path d={path} className="curve__line" />
        {points.map((point, index) => (
          <circle
            key={index}
            cx={point.x * SIZE}
            cy={SIZE - point.y * SIZE}
            r={5}
            className={`curve__handle ${dragging === index ? "is-dragging" : ""}`}
            onContextMenu={(event) => removePoint(event, index)}
          />
        ))}
      </svg>
      <p className="curve__hint">Drag to shape · click empty space to add · right-click a point to remove</p>
    </div>
  );
}
