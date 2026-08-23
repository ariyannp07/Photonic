import { describe, expect, it } from "vitest";
import {
  IDLE_BEFORE_EXPORT_MS,
  initialAutoExport,
  markDone,
  markFailed,
  markStale,
  mayStart,
  nextExport,
  pendingExports,
} from "./autoExport";
import type { ImageSummary } from "../types";

function photo(over: Partial<ImageSummary> & { id: string }): ImageSummary {
  return { has_raw: true, has_jpeg: true, edited: false, rating: 0, flag: "none", ...over };
}

const SHOOT: ImageSummary[] = [
  photo({ id: "A", flag: "pick", rating: 5 }),
  photo({ id: "B", flag: "none", rating: 5 }),
  photo({ id: "C", flag: "pick", rating: 3 }),
  photo({ id: "D", flag: "reject", rating: 4 }),
];

describe("pendingExports", () => {
  it("queues the photos marked good, in filmstrip order", () => {
    expect(pendingExports(SHOOT, initialAutoExport())).toEqual(["A", "C"]);
  });

  it("ignores photos that were never marked", () => {
    expect(pendingExports(SHOOT, initialAutoExport())).not.toContain("B");
  });

  it("ignores a rejected frame even if it is highly rated", () => {
    expect(pendingExports(SHOOT, initialAutoExport())).not.toContain("D");
  });

  it("skips what has already been written", () => {
    expect(pendingExports(SHOOT, initialAutoExport(["A"]))).toEqual(["C"]);
  });

  it("skips whatever is rendering right now", () => {
    const state = { ...initialAutoExport(), active: "A" };
    expect(pendingExports(SHOOT, state)).toEqual(["C"]);
  });

  it("is empty once everything marked is done", () => {
    expect(pendingExports(SHOOT, initialAutoExport(["A", "C"]))).toEqual([]);
  });
});

describe("nextExport", () => {
  it("takes the oldest first", () => {
    expect(nextExport(SHOOT, initialAutoExport())).toBe("A");
  });

  it("returns nothing while one is already running", () => {
    // One at a time: two full-resolution renders at once would fight for the
    // same GPU and make the editing you are doing crawl.
    expect(nextExport(SHOOT, { ...initialAutoExport(), active: "A" })).toBeNull();
  });

  it("returns nothing when there is nothing to do", () => {
    expect(nextExport(SHOOT, initialAutoExport(["A", "C"]))).toBeNull();
  });
});

describe("mayStart", () => {
  const base = {
    enabled: true,
    msSinceEdit: IDLE_BEFORE_EXPORT_MS,
    batchRunning: false,
    loadingImage: false,
    active: null,
  };

  it("starts once the editing has gone quiet", () => {
    expect(mayStart(base)).toBe(true);
  });

  it("waits while a slider is still moving", () => {
    expect(mayStart({ ...base, msSinceEdit: 200 })).toBe(false);
  });

  it("stays out of the way of a manual batch", () => {
    expect(mayStart({ ...base, batchRunning: true })).toBe(false);
  });

  it("waits while a photo is still decoding", () => {
    expect(mayStart({ ...base, loadingImage: true })).toBe(false);
  });

  it("does nothing when switched off", () => {
    expect(mayStart({ ...base, enabled: false })).toBe(false);
  });

  it("never runs two at once", () => {
    expect(mayStart({ ...base, active: "A" })).toBe(false);
  });
});

describe("bookkeeping", () => {
  it("marking done clears the active slot", () => {
    const state = markDone({ ...initialAutoExport(), active: "A" }, "A");
    expect(state.done.has("A")).toBe(true);
    expect(state.active).toBeNull();
  });

  it("editing a photo after it was sent queues it again", () => {
    // The file on disk no longer matches the screen. Leaving it stale is the
    // one outcome nobody would forgive.
    const state = markStale(initialAutoExport(["A"]), "A");
    expect(state.done.has("A")).toBe(false);
    expect(pendingExports(SHOOT, state)).toEqual(["A", "C"]);
  });

  it("editing a photo that was never sent changes nothing", () => {
    const before = initialAutoExport(["A"]);
    expect(markStale(before, "C")).toBe(before);
  });

  it("a failure is recorded and not retried forever", () => {
    // A frame that cannot be written must not sit at the head of the queue
    // blocking every photo behind it.
    const state = markFailed({ ...initialAutoExport(), active: "A" }, "A", "disk full");
    expect(state.failures).toEqual([{ id: "A", error: "disk full" }]);
    expect(nextExport(SHOOT, state)).toBe("C");
  });

  it("a repeated failure is not listed twice", () => {
    let state = markFailed(initialAutoExport(), "A", "disk full");
    state = markStale(state, "A");
    state = markFailed(state, "A", "disk full again");
    expect(state.failures).toHaveLength(1);
    expect(state.failures[0]!.error).toBe("disk full again");
  });

  it("never mutates the state handed in", () => {
    const before = initialAutoExport(["A"]);
    const snapshot = [...before.done];
    markDone(before, "C");
    markStale(before, "A");
    markFailed(before, "C", "x");
    expect([...before.done]).toEqual(snapshot);
  });
});
