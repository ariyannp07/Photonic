/** Local adjustments.
 *
 * This is the part global sliders cannot do: brightening a face without
 * flattening the room behind it, holding a sky down while the foreground opens
 * up. Each mask carries its own small set of adjustments.
 */

import { Slider } from "./Slider";
import { createMask, maskIsNeutral, removeMask, updateMask } from "../state/defaults";
import type { Adjustments, Edit, Mask, MaskKind } from "../types";

interface MaskPanelProps {
  edit: Edit;
  selectedMaskId: string | null;
  showMaskOverlay: boolean;
  onChange: (edit: Edit, label: string) => void;
  onCommit: () => void;
  onSelectMask: (id: string | null) => void;
  onToggleOverlay: (show: boolean) => void;
}

const MASK_TYPES: { kind: MaskKind; label: string; hint: string }[] = [
  { kind: "radial", label: "Radial", hint: "An oval — faces, lamps, a subject" },
  { kind: "linear", label: "Graduated", hint: "A soft edge — skies, foregrounds" },
  {
    kind: "polygon",
    label: "Outline",
    hint: "Trace a shape around a specific thing — click round it on the photo",
  },
  {
    kind: "full",
    label: "Brightness",
    hint: "Selects by brightness, not position — e.g. only the lamps, or only the shade",
  },
];

export function MaskPanel({
  edit,
  selectedMaskId,
  showMaskOverlay,
  onChange,
  onCommit,
  onSelectMask,
  onToggleOverlay,
}: MaskPanelProps) {
  const selected = edit.masks.find((mask) => mask.id === selectedMaskId) ?? null;

  const addMask = (kind: MaskKind) => {
    if (edit.masks.length >= 8) return;
    const mask = createMask(kind);
    onChange({ ...edit, masks: [...edit.masks, mask] }, `mask.add.${mask.id}`);
    onSelectMask(mask.id);
    onCommit();
  };

  const patchMask = (patch: Partial<Mask>, label: string) => {
    if (!selected) return;
    onChange(updateMask(edit, selected.id, patch), label);
  };

  const adjust = (key: keyof Adjustments) => (value: number) => {
    if (!selected) return;
    onChange(
      updateMask(edit, selected.id, {
        adjustments: { ...selected.adjustments, [key]: value },
      }),
      `mask.${selected.id}.${key}`,
    );
  };

  return (
    <div className="panel masks">
      <div className="masks__head">
        <span>Masks</span>
        <div className="masks__add">
          {MASK_TYPES.map((type) => (
            <button
              key={type.kind}
              type="button"
              onClick={() => addMask(type.kind)}
              disabled={edit.masks.length >= 8}
              title={type.hint}
            >
              + {type.label}
            </button>
          ))}
        </div>
      </div>

      {edit.masks.length === 0 && (
        <p className="masks__empty">
          No local adjustments. Add a radial to lift a face, a graduated mask to hold a sky,
          or an outline to trace one thing exactly.
        </p>
      )}

      <ul className="masks__list">
        {edit.masks.map((mask) => (
          <li
            key={mask.id}
            className={`masks__item ${mask.id === selectedMaskId ? "is-selected" : ""}`}
          >
            <button
              type="button"
              className="masks__name"
              onClick={() => onSelectMask(mask.id === selectedMaskId ? null : mask.id)}
            >
              {mask.name}
              {maskIsNeutral(mask) && <em title="No adjustments set yet"> · empty</em>}
            </button>
            <button
              type="button"
              className="masks__toggle"
              onClick={() => onChange(updateMask(edit, mask.id, { enabled: !mask.enabled }), "mask.enabled")}
              title={mask.enabled ? "Disable" : "Enable"}
            >
              {mask.enabled ? "◉" : "○"}
            </button>
            <button
              type="button"
              className="masks__delete"
              onClick={() => {
                onChange(removeMask(edit, mask.id), "mask.remove");
                if (mask.id === selectedMaskId) onSelectMask(null);
                onCommit();
              }}
              title="Delete mask"
            >
              ×
            </button>
          </li>
        ))}
      </ul>

      {selected && (
        <div className="masks__editor">
          <label className="checkline">
            <input
              type="checkbox"
              checked={showMaskOverlay}
              onChange={(event) => onToggleOverlay(event.target.checked)}
            />
            Show mask coverage
          </label>

          <label className="masks__note">
            <span>What this mask is for</span>
            <input
              type="text"
              value={selected.note}
              placeholder="e.g. her face — luminous, cooler than the venue"
              maxLength={300}
              onChange={(event) => patchMask({ note: event.target.value }, "mask.note")}
              onBlur={onCommit}
            />
          </label>

          <Slider label="Feather" value={selected.feather} min={0} max={100} defaultValue={60}
            onChange={(value) => patchMask({ feather: value }, "mask.feather")} onCommit={onCommit} />
          <Slider label="Opacity" value={selected.opacity} min={0} max={100} defaultValue={100}
            onChange={(value) => patchMask({ opacity: value }, "mask.opacity")} onCommit={onCommit} />

          <label className="checkline">
            <input
              type="checkbox"
              checked={selected.invert}
              onChange={(event) => {
                patchMask({ invert: event.target.checked }, "mask.invert");
                onCommit();
              }}
            />
            Invert
          </label>

          <label className="checkline">
            <input
              type="checkbox"
              checked={selected.luma_range !== null}
              onChange={(event) => {
                patchMask(
                  { luma_range: event.target.checked ? { low: 0, high: 1, softness: 0.2 } : null },
                  "mask.range",
                );
                onCommit();
              }}
            />
            Limit by brightness
          </label>

          {selected.luma_range && (
            <>
              <Slider label="From" value={selected.luma_range.low} min={0} max={1} step={0.01}
                onChange={(value) =>
                  patchMask({ luma_range: { ...selected.luma_range!, low: value } }, "mask.range.low")
                }
                onCommit={onCommit} />
              <Slider label="To" value={selected.luma_range.high} min={0} max={1} step={0.01} defaultValue={1}
                onChange={(value) =>
                  patchMask({ luma_range: { ...selected.luma_range!, high: value } }, "mask.range.high")
                }
                onCommit={onCommit} />
              <Slider label="Softness" value={selected.luma_range.softness} min={0} max={1} step={0.01} defaultValue={0.2}
                onChange={(value) =>
                  patchMask({ luma_range: { ...selected.luma_range!, softness: value } }, "mask.range.soft")
                }
                onCommit={onCommit} />
            </>
          )}

          <hr />

          <Slider label="Exposure" value={selected.adjustments.exposure} min={-4} max={4} step={0.01}
            onChange={adjust("exposure")} onCommit={onCommit} />
          <Slider label="Contrast" value={selected.adjustments.contrast} min={-100} max={100}
            onChange={adjust("contrast")} onCommit={onCommit} />
          <Slider label="Highlights" value={selected.adjustments.highlights} min={-100} max={100}
            onChange={adjust("highlights")} onCommit={onCommit} />
          <Slider label="Shadows" value={selected.adjustments.shadows} min={-100} max={100}
            onChange={adjust("shadows")} onCommit={onCommit} />
          <Slider label="Temperature" value={selected.adjustments.temperature} min={-100} max={100}
            onChange={adjust("temperature")} onCommit={onCommit} />
          <Slider label="Saturation" value={selected.adjustments.saturation} min={-100} max={100}
            onChange={adjust("saturation")} onCommit={onCommit} />
          <Slider label="Clarity" value={selected.adjustments.clarity} min={-100} max={100}
            onChange={adjust("clarity")} onCommit={onCommit} />
        </div>
      )}
    </div>
  );
}
