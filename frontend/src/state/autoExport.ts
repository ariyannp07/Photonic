/**
 * Continuous export: send each photo as it is marked, not at the end.
 *
 * Rating a shoot and exporting it are the same pass of work, but the export is
 * the slow half — twenty seconds a frame. Deferring all of it to the end means
 * an hour of watching a progress bar after the interesting part is finished.
 * Marking a photo with the check is a decision that it is done, so that is the
 * moment to start rendering it.
 *
 * The rules that keep it out of the way:
 *
 *   * one at a time, so it never competes with itself
 *   * only when you have stopped touching the sliders for a moment
 *   * files are overwritten by name, never numbered, so a photo you revise
 *     after marking it replaces its own export instead of accumulating
 *     DSCF0001-1.jpg, -2, -3 behind your back
 */

import type { ImageSummary } from "../types";

/** How quiet the editing has to be before another export starts. */
export const IDLE_BEFORE_EXPORT_MS = 2500;

export interface AutoExportState {
  /** Ids already written in this session, or found on disk at startup. */
  done: Set<string>;
  /** The one currently rendering. */
  active: string | null;
  failures: { id: string; error: string }[];
}

export function initialAutoExport(exported: Iterable<string> = []): AutoExportState {
  return { done: new Set(exported), active: null, failures: [] };
}

/**
 * Photos marked as good that have not been written yet, in filmstrip order.
 *
 * A rejected frame is excluded even if it was picked earlier: the later
 * decision wins, the same way it does for a manual batch.
 */
export function pendingExports(images: ImageSummary[], state: AutoExportState): string[] {
  return images
    .filter(
      (image) =>
        image.flag === "pick" && !state.done.has(image.id) && image.id !== state.active,
    )
    .map((image) => image.id);
}

/** The next photo to render, or null if there is nothing to do. */
export function nextExport(images: ImageSummary[], state: AutoExportState): string | null {
  if (state.active !== null) return null;
  return pendingExports(images, state)[0] ?? null;
}

/**
 * Whether an export may start right now.
 *
 * Held back while a slider is moving, while a manual batch is running, and
 * while a photo is still decoding, so the work you are doing always wins over
 * the work happening for you.
 */
export function mayStart(options: {
  enabled: boolean;
  msSinceEdit: number;
  batchRunning: boolean;
  loadingImage: boolean;
  active: string | null;
}): boolean {
  return (
    options.enabled &&
    !options.batchRunning &&
    !options.loadingImage &&
    options.active === null &&
    options.msSinceEdit >= IDLE_BEFORE_EXPORT_MS
  );
}

/** Mark a photo as written. */
export function markDone(state: AutoExportState, id: string): AutoExportState {
  const done = new Set(state.done);
  done.add(id);
  return { ...state, done, active: null };
}

/**
 * Mark a photo as needing another pass.
 *
 * Called when a photo that has already been sent is edited again — the file on
 * disk no longer matches what is on screen, and quietly leaving it stale is
 * the one outcome nobody would forgive.
 */
export function markStale(state: AutoExportState, id: string): AutoExportState {
  if (!state.done.has(id)) return state;
  const done = new Set(state.done);
  done.delete(id);
  return { ...state, done };
}

export function markFailed(state: AutoExportState, id: string, error: string): AutoExportState {
  // Recorded as done as well, so one unwritable frame cannot spin forever at
  // the head of the queue and starve every photo behind it.
  const done = new Set(state.done);
  done.add(id);
  return {
    ...state,
    done,
    active: null,
    failures: [...state.failures.filter((f) => f.id !== id), { id, error }],
  };
}
