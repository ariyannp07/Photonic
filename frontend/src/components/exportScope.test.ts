import { describe, expect, it } from "vitest";
import { resolveScope, type ExportScope } from "./ExportPanel";
import { applyFilter } from "./Filmstrip";
import type { ImageSummary } from "../types";

function photo(over: Partial<ImageSummary> & { id: string }): ImageSummary {
  return {
    has_raw: true,
    has_jpeg: true,
    edited: false,
    rating: 0,
    flag: "none",
    ...over,
  };
}

const SHOOT: ImageSummary[] = [
  photo({ id: "A", rating: 5, flag: "pick", edited: true }),
  photo({ id: "B", rating: 3, edited: true }),
  photo({ id: "C", rating: 0 }),
  photo({ id: "D", rating: 4, flag: "reject", edited: true }),
  photo({ id: "E", rating: 1, flag: "pick" }),
];

const resolve = (scope: ExportScope, selection = new Set<string>(), current: string | null = "C") =>
  resolveScope(scope, SHOOT, current, selection);

describe("resolveScope", () => {
  it("exports just the open photo", () => {
    expect(resolve({ kind: "current" })).toEqual(["C"]);
  });

  it("handles no photo being open", () => {
    expect(resolve({ kind: "current" }, new Set(), null)).toEqual([]);
  });

  it("exports the picks", () => {
    expect(resolve({ kind: "picked" })).toEqual(["A", "E"]);
  });

  it("exports at or above a star threshold", () => {
    expect(resolve({ kind: "rated", minimum: 3 })).toEqual(["A", "B"]);
    expect(resolve({ kind: "rated", minimum: 4 })).toEqual(["A"]);
  });

  it("leaves rejected frames out of a star threshold", () => {
    // D is 4 stars but rejected: a later decision to cut it should win over an
    // earlier rating, or the reject flag would be useless.
    expect(resolve({ kind: "rated", minimum: 4 })).not.toContain("D");
  });

  it("leaves rejected frames out of 'everything'", () => {
    expect(resolve({ kind: "all" })).toEqual(["A", "B", "C", "E"]);
  });

  it("exports an explicit selection", () => {
    expect(resolve({ kind: "selection" }, new Set(["B", "D"]))).toEqual(["B", "D"]);
  });

  it("an explicit selection overrides the reject flag", () => {
    // Picking a frame by hand is a deliberate instruction.
    expect(resolve({ kind: "selection" }, new Set(["D"]))).toEqual(["D"]);
  });

  it("returns photos in filmstrip order, not selection order", () => {
    expect(resolve({ kind: "selection" }, new Set(["E", "A"]))).toEqual(["A", "E"]);
  });

  it("never returns duplicates", () => {
    const ids = resolve({ kind: "all" });
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("applyFilter", () => {
  it("all shows everything, rejects included", () => {
    expect(applyFilter(SHOOT, "all")).toHaveLength(5);
  });

  it("picked shows only picks", () => {
    expect(applyFilter(SHOOT, "picked").map((p) => p.id)).toEqual(["A", "E"]);
  });

  it("rated excludes unrated and rejected", () => {
    expect(applyFilter(SHOOT, "rated").map((p) => p.id)).toEqual(["A", "B", "E"]);
  });

  it("edited shows photos with stored adjustments", () => {
    expect(applyFilter(SHOOT, "edited").map((p) => p.id)).toEqual(["A", "B", "D"]);
  });

  it("rejected isolates the cut frames so they can be reviewed", () => {
    expect(applyFilter(SHOOT, "rejected").map((p) => p.id)).toEqual(["D"]);
  });

  it("filtering never invents or drops photos beyond its rule", () => {
    for (const name of ["all", "picked", "rated", "edited", "rejected"] as const) {
      const result = applyFilter(SHOOT, name);
      expect(result.every((item) => SHOOT.includes(item))).toBe(true);
    }
  });
});
