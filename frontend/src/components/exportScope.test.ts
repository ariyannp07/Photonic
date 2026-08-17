import { describe, expect, it } from "vitest";
import { orderByRating, ratingFolder, resolveScope, type ExportScope } from "./ExportPanel";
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

describe("ratingFolder", () => {
  it("files each rating under a name that reads like a folder", () => {
    expect(ratingFolder(5)).toBe("5 stars");
    expect(ratingFolder(4)).toBe("4 stars");
    expect(ratingFolder(1)).toBe("1 star");
  });

  it("gives the ones you never got to a home of their own", () => {
    expect(ratingFolder(0)).toBe("Unrated");
  });

  it("sorts one through five before Unrated in a directory listing", () => {
    const folders = [0, 5, 1, 3, 4, 2].map(ratingFolder).sort();

    expect(folders).toEqual(["1 star", "2 stars", "3 stars", "4 stars", "5 stars", "Unrated"]);
  });

  it("never produces a name the backend would refuse", () => {
    // Segments must start alphanumeric and avoid separators, or the export
    // fails per photo — after the tiles have already been rendered.
    const safe = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
    for (const rating of [0, 1, 2, 3, 4, 5]) {
      expect(ratingFolder(rating)).toMatch(safe);
    }
  });

  it("clamps anything out of range rather than inventing a folder", () => {
    expect(ratingFolder(9)).toBe("5 stars");
    expect(ratingFolder(-2)).toBe("Unrated");
    expect(ratingFolder(3.4)).toBe("3 stars");
  });
});

describe("orderByRating", () => {
  const shoot: ImageSummary[] = [
    photo({ id: "a", rating: 5 }),
    photo({ id: "b", rating: 0 }),
    photo({ id: "c", rating: 4 }),
    photo({ id: "d", rating: 5 }),
    photo({ id: "e", rating: 1 }),
  ];

  it("finishes the best group first, so it can be uploaded while the rest runs", () => {
    expect(orderByRating(shoot.map((i) => i.id), shoot)).toEqual(["a", "d", "c", "e", "b"]);
  });

  it("keeps filmstrip order inside a group", () => {
    const fives = orderByRating(["d", "a"], [photo({ id: "d", rating: 5 }), photo({ id: "a", rating: 5 })]);
    expect(fives).toEqual(["d", "a"]);
  });

  it("groups are contiguous — a rating is never revisited", () => {
    const ordered = orderByRating(shoot.map((i) => i.id), shoot);
    const ratings = ordered.map((id) => shoot.find((i) => i.id === id)!.rating);
    const seen = new Set<number>();

    for (let i = 0; i < ratings.length; i++) {
      if (i > 0 && ratings[i] !== ratings[i - 1]) {
        // Coming back to a rating already left behind would mean a folder
        // looks complete and then grows again after you started uploading it.
        expect(seen.has(ratings[i]!)).toBe(false);
      }
      seen.add(ratings[i]!);
    }
  });

  it("exports exactly the same photos, just in a different order", () => {
    const ids = shoot.map((i) => i.id);
    expect([...orderByRating(ids, shoot)].sort()).toEqual([...ids].sort());
  });

  it("puts the unrated last rather than dropping them", () => {
    const ordered = orderByRating(shoot.map((i) => i.id), shoot);
    expect(ordered[ordered.length - 1]).toBe("b");
  });

  it("survives an id with no matching photo", () => {
    expect(orderByRating(["ghost", "a"], shoot)).toEqual(["a", "ghost"]);
  });
});
