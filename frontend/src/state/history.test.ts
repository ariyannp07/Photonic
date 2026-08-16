import { describe, expect, it } from "vitest";
import {
  canRedo,
  canUndo,
  COALESCE_WINDOW_MS,
  initHistory,
  push,
  pushDiscrete,
  redo,
  undo,
} from "./history";
import { neutralEdit, setGlobal } from "./defaults";
import type { Edit } from "../types";

const withExposure = (value: number): Edit => setGlobal(neutralEdit(), "exposure", value);

describe("history", () => {
  it("starts with nothing to undo", () => {
    const state = initHistory(neutralEdit());

    expect(canUndo(state)).toBe(false);
    expect(canRedo(state)).toBe(false);
  });

  it("undo restores the previous state", () => {
    let state = initHistory(withExposure(0));
    state = push(state, withExposure(1), "exposure", 0);
    state = push(state, withExposure(2), "contrast", 10_000);

    expect(state.present.globals.exposure).toBe(2);
    state = undo(state);
    expect(state.present.globals.exposure).toBe(1);
    state = undo(state);
    expect(state.present.globals.exposure).toBe(0);
  });

  it("redo replays an undone state", () => {
    let state = initHistory(withExposure(0));
    state = push(state, withExposure(1), "exposure", 0);
    state = undo(state);

    expect(canRedo(state)).toBe(true);
    state = redo(state);
    expect(state.present.globals.exposure).toBe(1);
  });

  it("collapses a slider drag into one undo step", () => {
    // A drag emits a change per pointer move; without coalescing, undo would
    // walk back through hundreds of intermediate values.
    let state = initHistory(withExposure(0));
    for (let i = 1; i <= 40; i++) {
      state = push(state, withExposure(i / 40), "exposure", i * 5);
    }

    expect(state.present.globals.exposure).toBeCloseTo(1);
    state = undo(state);
    expect(state.present.globals.exposure).toBe(0);
  });

  it("does not coalesce across different fields", () => {
    let state = initHistory(neutralEdit());
    state = push(state, withExposure(1), "exposure", 0);
    state = push(state, setGlobal(withExposure(1), "contrast", 20), "contrast", 10);

    state = undo(state);
    expect(state.present.globals.contrast).toBe(0);
    expect(state.present.globals.exposure).toBe(1);
  });

  it("does not coalesce once the window has passed", () => {
    let state = initHistory(withExposure(0));
    state = push(state, withExposure(1), "exposure", 0);
    state = push(state, withExposure(2), "exposure", COALESCE_WINDOW_MS + 1);

    state = undo(state);
    expect(state.present.globals.exposure).toBe(1);
  });

  it("pushDiscrete never merges with what came before", () => {
    let state = initHistory(withExposure(0));
    state = push(state, withExposure(1), "exposure", 0);
    state = pushDiscrete(state, withExposure(9), 1);

    state = undo(state);
    expect(state.present.globals.exposure).toBe(1);
  });

  it("a new change clears the redo stack", () => {
    let state = initHistory(withExposure(0));
    state = push(state, withExposure(1), "exposure", 0);
    state = undo(state);
    state = push(state, withExposure(5), "contrast", 10_000);

    expect(canRedo(state)).toBe(false);
  });

  it("undo and redo at the ends are no-ops", () => {
    const state = initHistory(neutralEdit());

    expect(undo(state)).toBe(state);
    expect(redo(state)).toBe(state);
  });

  it("ignores a push of the identical state", () => {
    const start = initHistory(neutralEdit());
    const same = push(start, start.present, "exposure", 0);

    expect(same).toBe(start);
  });

  it("bounds how far back history grows", () => {
    let state = initHistory(neutralEdit());
    for (let i = 0; i < 500; i++) {
      state = push(state, withExposure(i / 500), `field${i}`, i * 10_000);
    }

    expect(state.past.length).toBeLessThanOrEqual(100);
  });
});
