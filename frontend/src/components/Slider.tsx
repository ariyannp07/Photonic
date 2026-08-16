/** A single labelled slider.
 *
 * Double-clicking anywhere on the row resets to the default — the fastest way
 * out of an experiment that did not work, and the behaviour people expect from
 * Lightroom.
 */

import { useCallback, useId } from "react";

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  hint?: string;
  onChange: (value: number) => void;
  onCommit?: () => void;
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  hint,
  onChange,
  onCommit,
}: SliderProps) {
  const id = useId();
  const modified = Math.abs(value - defaultValue) > 1e-6;

  const reset = useCallback(() => {
    onChange(defaultValue);
    onCommit?.();
  }, [defaultValue, onChange, onCommit]);

  const decimals = step < 1 ? 2 : 0;

  return (
    <div className={`slider ${modified ? "slider--modified" : ""}`} onDoubleClick={reset}>
      <div className="slider__head">
        <label htmlFor={id} title={hint}>
          {label}
        </label>
        <button
          type="button"
          className="slider__value"
          onClick={reset}
          title={modified ? "Click to reset" : undefined}
        >
          {value > 0 && defaultValue === 0 ? "+" : ""}
          {value.toFixed(decimals)}
        </button>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
    </div>
  );
}
