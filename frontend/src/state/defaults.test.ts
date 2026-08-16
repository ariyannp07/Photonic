import { describe, expect, it } from "vitest";
import {
  createMask,
  isEdited,
  maskIsNeutral,
  neutralEdit,
  removeMask,
  setGlobal,
  setMaskAdjustment,
  updateMask,
} from "./defaults";

describe("edit helpers are immutable", () => {
  it("setGlobal returns a new edit and leaves the original alone", () => {
    const original = neutralEdit();
    const updated = setGlobal(original, "exposure", 1.2);

    expect(updated.globals.exposure).toBe(1.2);
    expect(original.globals.exposure).toBe(0);
    expect(updated).not.toBe(original);
    expect(updated.globals).not.toBe(original.globals);
  });

  it("setGlobal leaves sibling values untouched", () => {
    const start = setGlobal(neutralEdit(), "vibrance", 30);
    const updated = setGlobal(start, "exposure", 0.5);

    expect(updated.globals.vibrance).toBe(30);
  });

  it("updateMask does not mutate the mask array", () => {
    const withMask = { ...neutralEdit(), masks: [createMask("radial")] };
    const id = withMask.masks[0]!.id;

    const updated = updateMask(withMask, id, { opacity: 40 });

    expect(updated.masks[0]!.opacity).toBe(40);
    expect(withMask.masks[0]!.opacity).toBe(100);
    expect(updated.masks).not.toBe(withMask.masks);
  });

  it("setMaskAdjustment touches only the named mask", () => {
    const a = createMask("radial");
    const b = createMask("linear");
    const edit = { ...neutralEdit(), masks: [a, b] };

    const updated = setMaskAdjustment(edit, b.id, "exposure", 0.8);

    expect(updated.masks[1]!.adjustments.exposure).toBe(0.8);
    expect(updated.masks[0]!.adjustments.exposure).toBe(0);
    expect(edit.masks[1]!.adjustments.exposure).toBe(0);
  });

  it("removeMask leaves the original list intact", () => {
    const mask = createMask("radial");
    const edit = { ...neutralEdit(), masks: [mask] };

    const updated = removeMask(edit, mask.id);

    expect(updated.masks).toHaveLength(0);
    expect(edit.masks).toHaveLength(1);
  });
});

describe("createMask", () => {
  it("gives every mask a unique id", () => {
    const ids = new Set(Array.from({ length: 50 }, () => createMask("radial").id));

    expect(ids.size).toBe(50);
  });

  it("builds the right geometry per kind", () => {
    expect(createMask("radial").geometry.kind).toBe("radial");
    expect(createMask("linear").geometry.kind).toBe("linear");
    expect(createMask("brush").geometry.kind).toBe("brush");
  });

  it("starts neutral so it changes nothing until adjusted", () => {
    expect(maskIsNeutral(createMask("radial"))).toBe(true);
  });
});

describe("isEdited", () => {
  it("is false for a fresh edit", () => {
    expect(isEdited(neutralEdit())).toBe(false);
  });

  it("notices a moved slider", () => {
    expect(isEdited(setGlobal(neutralEdit(), "exposure", 0.1))).toBe(true);
  });

  it("notices a moved curve", () => {
    const edit = setGlobal(neutralEdit(), "curve", [
      { x: 0, y: 0.06 },
      { x: 1, y: 1 },
    ]);

    expect(isEdited(edit)).toBe(true);
  });

  it("notices a colour-mixer change", () => {
    const edit = neutralEdit();
    const changed = setGlobal(edit, "hsl", {
      ...edit.globals.hsl,
      blue: { hue: 0, sat: 18, lum: 0 },
    });

    expect(isEdited(changed)).toBe(true);
  });

  it("notices an added mask", () => {
    expect(isEdited({ ...neutralEdit(), masks: [createMask("radial")] })).toBe(true);
  });

  it("does not report grade_blend's default as an edit", () => {
    // grade_blend defaults to 50 rather than 0; a naive "differs from zero"
    // check would mark every untouched photo as edited.
    expect(isEdited(setGlobal(neutralEdit(), "grade_blend", 50))).toBe(false);
  });
});
