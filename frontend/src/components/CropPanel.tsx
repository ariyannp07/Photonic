/**
 * Crop, rotate and straighten controls.
 *
 * The output resolution is shown live and prominently, because it is the whole
 * argument for cropping a 40MP file: you can take half the frame and still have
 * more pixels than almost any use needs. Rotation sits next to it for the same
 * reason — turning a photo costs nothing, and the number proves it.
 */

import { Slider } from "./Slider";
import {
  ASPECT_PRESETS,
  constrainCrop,
  cropForAspect,
  cropOutputSize,
  FULL_FRAME,
  isFullFrame,
  rotateCrop,
  rotatedAspect,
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
  // Everything the panel measures is in the frame after rotation, which is the
  // one the photographer is looking at.
  const imageAspect =
    sourceHeight > 0 ? rotatedAspect(sourceWidth, sourceHeight, edit.crop.turns) : 1.5;
  const size = cropOutputSize(edit.crop, sourceWidth, sourceHeight);
  const full = cropOutputSize(FULL_FRAME, sourceWidth, sourceHeight);
  const retained = full.megapixels > 0 ? (size.megapixels / full.megapixels) * 100 : 100;

  const setCrop = (crop: Crop, label: string) =>
    onChange({ ...edit, crop: constrainCrop(crop, imageAspect) }, label);

  const turn = (quarterTurns: number) => {
    // Constrain against the *new* frame: a crop that fitted a landscape shape
    // may not fit the portrait one it just became.
    const rotated = rotateCrop(edit.crop, quarterTurns);
    const aspect = rotatedAspect(sourceWidth, sourceHeight, rotated.turns);
    onChange({ ...edit, crop: constrainCrop(rotated, aspect) }, "crop.turn");
    onCommit();
  };

  const applyAspect = (preset: (typeof ASPECT_PRESETS)[number]) => {
    onAspectChange(preset.id);
    if (preset.id === "free") return;

    const ratio = preset.id === "original" ? imageAspect : preset.ratio;
    if (ratio === null) return;
    setCrop(cropForAspect(ratio, imageAspect, edit.crop.angle, edit.crop.turns), "crop.aspect");
    onCommit();
  };

  return (
    <div className="panel cropper">
      <div className="cropper__head">
        <span>Crop &amp; rotate</span>
        <button
          type="button"
          className={active ? "is-active" : ""}
          onClick={() => onToggle(!active)}
        >
          {active ? "Done" : "Adjust"}
        </button>
      </div>

      <div className="cropper__turns">
        <button type="button" title="Rotate left  ( [ )" onClick={() => turn(-1)}>
          ↺ Left
        </button>
        <button type="button" title="Rotate right  ( ] )" onClick={() => turn(1)}>
          ↻ Right
        </button>
        <span className="cropper__turnhint">
          {edit.crop.turns === 0 ? "Lossless" : `${edit.crop.turns * 90}° · lossless`}
        </span>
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
        hint="For a crooked horizon; the crop shrinks to stay inside the picture"
        onChange={(value) => setCrop({ ...edit.crop, angle: value }, "crop.angle")}
        onCommit={onCommit}
      />

      <div className="cropper__actions">
        <button
          type="button"
          onClick={() => {
            // Deliberately keeps the rotation. Someone who stood a sideways
            // photo up does not want resetting the rectangle to lay it back
            // down; that is what the rotate buttons are for.
            onChange({ ...edit, crop: { ...FULL_FRAME, turns: edit.crop.turns } }, "crop.reset");
            onAspectChange("free");
            onCommit();
          }}
          disabled={isFullFrame({ ...edit.crop, turns: 0 })}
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
