/** The main adjustment panel.
 *
 * Grouped and named the way a Lightroom user expects rather than the way
 * darktable's module list is organised — the whole point of the exercise.
 */

import { useState } from "react";
import { Slider } from "./Slider";
import { ToneCurve } from "./ToneCurve";
import type { Adjustments, Edit, GlobalParams } from "../types";
import { HSL_BANDS } from "../types";

interface SliderPanelProps {
  edit: Edit;
  onChange: (edit: Edit, label: string) => void;
  onCommit: () => void;
}

interface GroupProps {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}

function Group({ title, children, defaultOpen = true }: GroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`group ${open ? "" : "group--closed"}`}>
      <button type="button" className="group__title" onClick={() => setOpen(!open)}>
        <span className="group__chevron">{open ? "▾" : "▸"}</span>
        {title}
      </button>
      {open && <div className="group__body">{children}</div>}
    </section>
  );
}

export function SliderPanel({ edit, onChange, onCommit }: SliderPanelProps) {
  const g = edit.globals;

  const set = <K extends keyof GlobalParams>(key: K) => (value: GlobalParams[K]) =>
    onChange({ ...edit, globals: { ...edit.globals, [key]: value } }, String(key));

  const adjust = (key: keyof Adjustments) => (value: number) =>
    onChange({ ...edit, globals: { ...edit.globals, [key]: value } }, key);

  return (
    <div className="panel">
      <Group title="Light">
        <Slider label="Exposure" value={g.exposure} min={-5} max={5} step={0.01}
          hint="Overall brightness, in stops" onChange={adjust("exposure")} onCommit={onCommit} />
        <Slider label="Contrast" value={g.contrast} min={-100} max={100}
          onChange={adjust("contrast")} onCommit={onCommit} />
        <Slider label="Highlights" value={g.highlights} min={-100} max={100}
          hint="Pull down to recover blown skies" onChange={adjust("highlights")} onCommit={onCommit} />
        <Slider label="Shadows" value={g.shadows} min={-100} max={100}
          hint="Push up to open dark areas" onChange={adjust("shadows")} onCommit={onCommit} />
        <Slider label="Whites" value={g.whites} min={-100} max={100}
          onChange={adjust("whites")} onCommit={onCommit} />
        <Slider label="Blacks" value={g.blacks} min={-100} max={100}
          hint="Lift for a faded, filmic base" onChange={adjust("blacks")} onCommit={onCommit} />
      </Group>

      <Group title="Colour">
        <Slider label="Temperature" value={g.temperature} min={-100} max={100}
          hint="Warmer to the right, cooler to the left" onChange={adjust("temperature")} onCommit={onCommit} />
        <Slider label="Tint" value={g.tint} min={-100} max={100}
          hint="Green to magenta" onChange={adjust("tint")} onCommit={onCommit} />
        <Slider label="Vibrance" value={g.vibrance} min={-100} max={100}
          hint="Lifts muted colours, eases off around skin" onChange={adjust("vibrance")} onCommit={onCommit} />
        <Slider label="Saturation" value={g.saturation} min={-100} max={100}
          onChange={adjust("saturation")} onCommit={onCommit} />
      </Group>

      <Group title="Presence">
        <Slider label="Clarity" value={g.clarity} min={-100} max={100}
          hint="Midtone local contrast" onChange={adjust("clarity")} onCommit={onCommit} />
        <Slider label="Dehaze" value={g.dehaze} min={-100} max={100}
          onChange={adjust("dehaze")} onCommit={onCommit} />
        <Slider label="Sharpen" value={g.sharpen} min={0} max={100}
          onChange={set("sharpen")} onCommit={onCommit} />
        <Slider label="Denoise" value={g.denoise} min={0} max={100}
          onChange={set("denoise")} onCommit={onCommit} />
      </Group>

      <Group title="Tone curve" defaultOpen={false}>
        <ToneCurve
          points={g.curve}
          onChange={(points) => set("curve")(points)}
          onCommit={onCommit}
        />
      </Group>

      <Group title="Colour mixer" defaultOpen={false}>
        <HslMixer edit={edit} onChange={onChange} onCommit={onCommit} />
      </Group>

      <Group title="Grading" defaultOpen={false}>
        <GradeZoneControls zone="grade_shadows" label="Shadows" edit={edit}
          onChange={onChange} onCommit={onCommit} />
        <GradeZoneControls zone="grade_midtones" label="Midtones" edit={edit}
          onChange={onChange} onCommit={onCommit} />
        <GradeZoneControls zone="grade_highlights" label="Highlights" edit={edit}
          onChange={onChange} onCommit={onCommit} />
        <Slider label="Blend" value={g.grade_blend} min={0} max={100} defaultValue={50}
          onChange={set("grade_blend")} onCommit={onCommit} />
      </Group>

      <Group title="Effects" defaultOpen={false}>
        <Slider label="Vignette" value={g.vignette} min={-100} max={100}
          onChange={set("vignette")} onCommit={onCommit} />
        <Slider label="Grain" value={g.grain} min={0} max={100}
          onChange={set("grain")} onCommit={onCommit} />
      </Group>
    </div>
  );
}

function HslMixer({ edit, onChange, onCommit }: SliderPanelProps) {
  const [band, setBand] = useState<string>(HSL_BANDS[0]);
  const values = edit.globals.hsl[band] ?? { hue: 0, sat: 0, lum: 0 };

  const update = (key: "hue" | "sat" | "lum") => (value: number) =>
    onChange(
      {
        ...edit,
        globals: {
          ...edit.globals,
          hsl: { ...edit.globals.hsl, [band]: { ...values, [key]: value } },
        },
      },
      `hsl.${band}.${key}`,
    );

  return (
    <>
      <div className="bandpicker">
        {HSL_BANDS.map((name) => {
          const touched = Object.values(edit.globals.hsl[name] ?? {}).some((v) => v !== 0);
          return (
            <button
              key={name}
              type="button"
              className={`bandpicker__swatch ${band === name ? "is-active" : ""} ${touched ? "is-touched" : ""}`}
              style={{ background: bandColor(name) }}
              onClick={() => setBand(name)}
              title={name}
            />
          );
        })}
      </div>
      <Slider label="Hue" value={values.hue} min={-100} max={100} onChange={update("hue")} onCommit={onCommit} />
      <Slider label="Saturation" value={values.sat} min={-100} max={100} onChange={update("sat")} onCommit={onCommit} />
      <Slider label="Luminance" value={values.lum} min={-100} max={100} onChange={update("lum")} onCommit={onCommit} />
    </>
  );
}

function bandColor(name: string): string {
  const hues: Record<string, number> = {
    red: 0, orange: 30, yellow: 60, green: 120,
    aqua: 180, blue: 240, purple: 285, magenta: 325,
  };
  return `hsl(${hues[name] ?? 0} 70% 50%)`;
}

interface GradeProps extends SliderPanelProps {
  zone: "grade_shadows" | "grade_midtones" | "grade_highlights";
  label: string;
}

function GradeZoneControls({ zone, label, edit, onChange, onCommit }: GradeProps) {
  const values = edit.globals[zone];

  const update = (key: "hue" | "sat" | "lum") => (value: number) =>
    onChange(
      { ...edit, globals: { ...edit.globals, [zone]: { ...values, [key]: value } } },
      `${zone}.${key}`,
    );

  return (
    <div className="grade">
      <div className="grade__label">
        <span
          className="grade__swatch"
          style={{ background: `hsl(${values.hue} ${values.sat}% 55%)` }}
        />
        {label}
      </div>
      <Slider label="Hue" value={values.hue} min={0} max={360} onChange={update("hue")} onCommit={onCommit} />
      <Slider label="Strength" value={values.sat} min={0} max={100} onChange={update("sat")} onCommit={onCommit} />
      <Slider label="Luminance" value={values.lum} min={-100} max={100} onChange={update("lum")} onCommit={onCommit} />
    </div>
  );
}
