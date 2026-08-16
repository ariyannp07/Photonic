/**
 * The two straightening rails, drawn along the edges of the photo in crop mode.
 *
 * Grab the bottom rail to level against a horizon, the side rail to level
 * against something upright — a doorway, a minaret, the edge of a building.
 * Both move the same angle; you use whichever reference the photograph happens
 * to give you.
 *
 * The ticks are a repeating pattern that slides under a fixed centre marker,
 * so the scale can run the whole ±45° without the component ever needing to
 * know how long the rail is on screen.
 */

import { useEffect, useRef, useState } from "react";
import { angleFromDrag, formatAngle, rulerOffset, type RailAxis } from "../gl/straighten";

interface StraightenRailsProps {
  angle: number;
  onChange: (angle: number) => void;
  onCommit: () => void;
  /** Told to the viewer so it can show a finer grid while you are levelling. */
  onDraggingChange: (dragging: boolean) => void;
}

export function StraightenRails({
  angle,
  onChange,
  onCommit,
  onDraggingChange,
}: StraightenRailsProps) {
  const [active, setActive] = useState<RailAxis | null>(null);
  const startRef = useRef<{ angle: number; x: number; y: number } | null>(null);

  const begin = (axis: RailAxis) => (event: React.PointerEvent) => {
    event.stopPropagation();
    event.preventDefault();
    startRef.current = { angle, x: event.clientX, y: event.clientY };
    setActive(axis);
    onDraggingChange(true);
  };

  // The drag is followed on the window rather than on the rail. Levelling is a
  // slow, watchful movement and the pointer wanders off a 26px strip
  // constantly; if the rail owned the events, the angle would stop responding
  // the moment your hand drifted onto the photo.
  useEffect(() => {
    if (!active) return;

    const move = (event: PointerEvent) => {
      const start = startRef.current;
      if (!start) return;
      const delta = active === "horizontal" ? event.clientX - start.x : event.clientY - start.y;
      onChange(angleFromDrag(start.angle, delta, active));
    };

    const end = () => {
      setActive(null);
      startRef.current = null;
      onDraggingChange(false);
      onCommit();
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [active, onChange, onCommit, onDraggingChange]);

  const reset = (event: React.MouseEvent) => {
    event.stopPropagation();
    onChange(0);
    onCommit();
  };

  const rail = (axis: RailAxis) => (
    <div
      className={`rail rail--${axis} ${active === axis ? "is-active" : ""}`}
      onPointerDown={begin(axis)}
      onDoubleClick={reset}
      title={
        axis === "horizontal"
          ? "Drag to level a horizon — double-click to reset"
          : "Drag to stand vertical lines upright — double-click to reset"
      }
    >
      <div
        className="rail__ticks"
        style={
          axis === "horizontal"
            ? { backgroundPositionX: `${rulerOffset(angle, axis)}px` }
            : { backgroundPositionY: `${rulerOffset(angle, axis)}px` }
        }
      />
      <div className="rail__centre" />
    </div>
  );

  return (
    <div className="rails">
      {rail("horizontal")}
      {rail("vertical")}
      <div className={`rail__readout ${active ? "is-active" : ""}`}>{formatAngle(angle)}</div>
    </div>
  );
}
