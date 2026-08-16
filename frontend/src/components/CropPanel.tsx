/**
 * Crop and straighten controls.
 *
 * The output resolution is shown live and prominently, because it is the whole
 * argument for cropping a 40MP file: you can take half the frame and still have
 * more pixels than almost any use needs.
 */

import { Slider } from "./Slider";
import {
  ASPECT_PRESETS,
  constrainCrop,
  cropForAspect,
  cropOutputSize,
  FULL_FRAME,
  isFullFrame,
  type AspectPresetId,
} from "../gl/crop";
import type { Crop, Edit } from "../types";

interface CropPanelProps {
  edit: Edit;
  sourceWidth: number;
  sourceHeight: number;
  active: boolean;
  aspect: AspectPresetId;
  onChange: (edit: Edit, label: string) => void;
  onCommit: () => void;
  onToggle: (active: boolean) => void;
  onAspectChange: (aspect: AspectPresetId) => void;
}

export function CropPanel({
  edit,
  sourceWidth,
  sourceHeight,
  active,
  aspect,
  onChange,
  onCommit,
  onToggle,
  onAspectChange,
}: CropPanelProps) {
  const imageAspect = sourceHeight > 0 ? sourceWidth / sourceHeight : 1.5;
  const size = cropOutputSize(edit.crop, sourceWidth, sourceHeight);
  const full = cropOutputSize(FULL_FRAME, sourceWidth, sourceHeight);
  const retained = full.megapixels > 0 ? (size.megapixels / full.megapixels) * 100 : 100;

  const setCrop = (crop: Crop, label: string) =>
    onChange({ ...edit, crop: constrainCrop(crop, imageAspect) }, label);

  const applyAspect = (preset: (typeof ASPECT_PRESETS)[number]) => {
    onAspectChange(preset.id);
    if (preset.id === "free") return;

    const ratio = preset.id === "original" ? imageAspect : preset.ratio;
    if (ratio === null) return;
    setCrop(cropForAspect(ratio, imageAspect, edit.crop.angle), "crop.aspect");
    onCommit();
  };

  return (
    <div className="panel cropper">
      <div className="cropper__head">
        <span>Crop</span>
        <button
          type="button"
          className={active ? "is-active" : ""}
          onClick={() => onToggle(!active)}
        >
          {active ? "Done" : "Adjust"}
        </button>
      </div>

      <div className="cropper__size">
        <strong>
          {size.width.toLocaleString()} × {size.height.toLocaleString()}
        </strong>
        <span>
          {size.megapixels.toFixed(1)} MP
          {retained < 99.5 && ` · ${Math.round(retained)}% of the frame`}
        </span>
      </div>

      <div className="cropper__aspects">
        {ASPECT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={aspect === preset.id ? "is-active" : ""}
            onClick={() => applyAspect(preset)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <Slider
        label="Straighten"
        value={edit.crop.angle}
        min={-45}
        max={45}
        step={0.1}
        hint="Rotates the frame; the crop shrinks to stay inside the picture"
        onChange={(value) => setCrop({ ...edit.crop, angle: value }, "crop.angle")}
        onCommit={onCommit}
      />

      <div className="cropper__actions">
        <button
          type="button"
          onClick={() => {
            onChange({ ...edit, crop: { ...FULL_FRAME } }, "crop.reset");
            onAspectChange("free");
            onCommit();
          }}
          disabled={isFullFrame(edit.crop)}
        >
          Reset crop
        </button>
      </div>

      {size.megapixels < 4 && (
        <p className="cropper__warn">
          Under 4 MP — still fine on screen, tight for a large print.
        </p>
      )}
    </div>
  );
}
