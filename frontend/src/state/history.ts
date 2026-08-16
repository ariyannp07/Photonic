/** Undo/redo over immutable edit states.
 *
 * Because every edit helper returns a new object, history is just an array of
 * references — no snapshotting or deep cloning needed.
 *
 * Slider drags would otherwise flood the stack with one entry per pixel of
 * mouse movement, so consecutive changes to the same field inside a short
 * window are coalesced into a single undo step.
 */

import type { Edit } from "../types";

export const COALESCE_WINDOW_MS = 600;
const MAX_HISTORY = 100;

export interface HistoryState {
  past: Edit[];
  present: Edit;
  future: Edit[];
  lastLabel: string | null;
  lastAt: number;
}

export function initHistory(present: Edit): HistoryState {
  return { past: [], present, future: [], lastLabel: null, lastAt: 0 };
}

/**
 * Record a new state.
 *
 * `label` identifies what changed (e.g. "exposure"). Repeated changes to the
 * same label within the coalesce window replace the previous entry rather than
 * stacking, so one drag is one undo.
 */
export function push(
  state: HistoryState,
  next: Edit,
  label: string,
  now: number = Date.now(),
): HistoryState {
  if (next === state.present) return state;

  const coalesce = label === state.lastLabel && now - state.lastAt < COALESCE_WINDOW_MS;
  if (coalesce) {
    return { ...state, present: next, future: [], lastAt: now };
  }

  const past = [...state.past, state.present].slice(-MAX_HISTORY);
  return { past, present: next, future: [], lastLabel: label, lastAt: now };
}

/** Record a state that must never merge with what came before it. */
export function pushDiscrete(state: HistoryState, next: Edit, now: number = Date.now()): HistoryState {
  const past = [...state.past, state.present].slice(-MAX_HISTORY);
  return { past, present: next, future: [], lastLabel: null, lastAt: now };
}

export function undo(state: HistoryState): HistoryState {
  const previous = state.past[state.past.length - 1];
  if (previous === undefined) return state;

  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
    lastLabel: null,
    lastAt: 0,
  };
}

export function redo(state: HistoryState): HistoryState {
  const next = state.future[0];
  if (next === undefined) return state;

  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
    lastLabel: null,
    lastAt: 0,
  };
}

export const canUndo = (state: HistoryState): boolean => state.past.length > 0;
export const canRedo = (state: HistoryState): boolean => state.future.length > 0;
