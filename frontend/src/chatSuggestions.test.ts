import { describe, expect, it } from "vitest";
import { chatSuggestions, MAX_SUGGESTIONS, type SuggestionContext } from "./chatSuggestions";
import type { ToneReading } from "./photoTone";
import { createMask, neutralEdit } from "./state/defaults";
import type { Edit } from "./types";

const NEUTRAL_TONE: ToneReading = {
  median: 0.45,
  spread: 0.55,
  clipping: false,
  crushed: false,
  dark: false,
  bright: false,
  flat: false,
  drab: false,
  warm: false,
  cool: false,
};

function context(overrides: Partial<SuggestionContext> = {}): SuggestionContext {
  return {
    edit: neutralEdit(),
    tone: NEUTRAL_TONE,
    notes: "",
    recipeName: null,
    portrait: false,
    ...overrides,
  };
}

function withMask(name: string, edit: Edit = neutralEdit()): Edit {
  return { ...edit, masks: [...edit.masks, { ...createMask("radial"), name }] };
}

describe("chatSuggestions", () => {
  it("offers nothing when no photo is open", () => {
    expect(chatSuggestions(context({ edit: null }))).toEqual([]);
  });

  it("always fills the row, and never repeats itself", () => {
    const lines = chatSuggestions(context());
    expect(lines).toHaveLength(MAX_SUGGESTIONS);
    expect(new Set(lines).size).toBe(MAX_SUGGESTIONS);
  });

  it("names the masks that are actually on this photo", () => {
    const lines = chatSuggestions(context({ edit: withMask("her face") }));
    expect(lines.some((line) => line.includes("her face"))).toBe(true);
  });

  it("does not talk about masks on a photo that has none", () => {
    const lines = chatSuggestions(context());
    expect(lines.some((line) => line.includes("mask"))).toBe(false);
  });

  it("ignores a mask that has been switched off", () => {
    const edit = withMask("her face");
    const disabled: Edit = {
      ...edit,
      masks: edit.masks.map((mask) => ({ ...mask, enabled: false })),
    };
    expect(chatSuggestions(context({ edit: disabled })).some((l) => l.includes("her face"))).toBe(
      false,
    );
  });

  it("leads with the mask you just added", () => {
    const edit = withMask("the lamps", withMask("her face"));
    expect(chatSuggestions(context({ edit }))[0]).toContain("the lamps");
  });

  // The whole point: two photos in the same folder should not read alike.
  it("gives a dark photo different lines from a blown-out one", () => {
    const dark = chatSuggestions(
      context({ tone: { ...NEUTRAL_TONE, dark: true, crushed: true } }),
    );
    const blown = chatSuggestions(context({ tone: { ...NEUTRAL_TONE, clipping: true } }));

    expect(dark).not.toEqual(blown);
    expect(dark.some((line) => line.includes("shadows"))).toBe(true);
    expect(blown.some((line) => line.includes("brightest"))).toBe(true);
  });

  it("says something about colour only when the colour warrants it", () => {
    const warm = chatSuggestions(context({ tone: { ...NEUTRAL_TONE, warm: true } }));
    expect(warm.some((line) => line.includes("orange"))).toBe(true);
    expect(chatSuggestions(context()).some((line) => line.includes("orange"))).toBe(false);
  });

  it("mentions the crop once you have made one", () => {
    const cropped: Edit = {
      ...neutralEdit(),
      crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5, angle: 0, turns: 0 },
    };
    expect(chatSuggestions(context({ edit: cropped })).some((l) => l.includes("crop"))).toBe(true);
    expect(chatSuggestions(context()).some((line) => line.includes("crop"))).toBe(false);
  });

  it("offers to build on a recipe by name", () => {
    const lines = chatSuggestions(context({ recipeName: "Golden Hour" }));
    expect(lines.some((line) => line.includes("golden hour"))).toBe(true);
  });

  it("offers to work from the notes only when there are notes", () => {
    expect(
      chatSuggestions(context({ notes: "dinner on the Bosphorus, should feel like dusk" })).some(
        (line) => line.includes("notes"),
      ),
    ).toBe(true);
    expect(chatSuggestions(context({ notes: "   " })).some((l) => l.includes("notes"))).toBe(false);
  });

  it("frames a portrait around the subject and a wide shot around the sky", () => {
    expect(chatSuggestions(context({ portrait: true })).join(" ")).toContain("subject");
    expect(chatSuggestions(context({ portrait: false })).join(" ")).toContain("sky");
  });

  it("still produces a full row when the photo has nothing notable about it", () => {
    expect(chatSuggestions(context({ tone: null }))).toHaveLength(MAX_SUGGESTIONS);
  });
});
