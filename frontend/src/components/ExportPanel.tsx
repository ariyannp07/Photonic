/**
 * Bulk export.
 *
 * The end of the workflow: having rated a shoot, send everything that made the
 * cut to one folder in a single unattended run. Each photo takes tens of
 * seconds, so progress is reported per photo and failures are collected rather
 * than aborting the batch — one unreadable file should not cost you the other
 * hundred.
 */

import { useState } from "react";
import type { ImageSummary } from "../types";

export type ExportScope =
  | { kind: "current" }
  | { kind: "selection" }
  | { kind: "picked" }
  | { kind: "rated"; minimum: number }
  | { kind: "all" };

export interface BatchProgress {
  done: number;
  total: number;
  currentId: string;
  detail: string;
}

interface ExportPanelProps {
  images: ImageSummary[];
  currentId: string | null;
  selection: Set<string>;
  progress: BatchProgress | null;
  failures: { id: string; error: string }[];
  onExport: (ids: string[], destination: string, groupByRating: boolean) => void;
  onCancel: () => void;
  auto: AutoExportView;
}

/** Everything the panel shows about the continuous exporter. */
export interface AutoExportView {
  enabled: boolean;
  destination: string;
  /** Marked good and waiting. */
  pending: number;
  /** Written so far. */
  done: number;
  /** Rendering right now, if any. */
  active: string | null;
  failures: { id: string; error: string }[];
  onToggle: (enabled: boolean) => void;
  onDestinationChange: (destination: string) => void;
}

/**
 * Subfolder for a photo's rating.
 *
 * Named so a directory listing sorts the way you would file the shoot by hand:
 * one star through five, then the ones you never got to.
 */
export function ratingFolder(rating: number): string {
  const stars = Math.min(Math.max(Math.round(rating), 0), 5);
  if (stars === 0) return "Unrated";
  return `${stars} star${stars === 1 ? "" : "s"}`;
}

/**
 * Finish one rating before starting the next, best first.
 *
 * An hour-long run that interleaves ratings has nothing usable in it until the
 * very end. Ordered this way, the folder you care about most is complete and
 * ready to upload while the rest is still going — the run becomes useful long
 * before it is finished.
 *
 * Stable inside each rating, so a group still comes out in filmstrip order.
 */
export function orderByRating(ids: string[], images: ImageSummary[]): string[] {
  const rating = new Map(images.map((image) => [image.id, image.rating]));
  return ids
    .map((id, index) => ({ id, index, rating: rating.get(id) ?? 0 }))
    .sort((a, b) => b.rating - a.rating || a.index - b.index)
    .map((entry) => entry.id);
}

/** Which photos a scope resolves to, in filmstrip order. */
export function resolveScope(
  scope: ExportScope,
  images: ImageSummary[],
  currentId: string | null,
  selection: Set<string>,
): string[] {
  switch (scope.kind) {
    case "current":
      return currentId ? [currentId] : [];
    case "selection":
      return images.filter((image) => selection.has(image.id)).map((image) => image.id);
    case "picked":
      return images.filter((image) => image.flag === "pick").map((image) => image.id);
    case "rated":
      // Rejected frames stay out even if they were rated earlier in the pass.
      return images
        .filter((image) => image.rating >= scope.minimum && image.flag !== "reject")
        .map((image) => image.id);
    case "all":
      return images.filter((image) => image.flag !== "reject").map((image) => image.id);
  }
}

export function ExportPanel({
  images,
  currentId,
  selection,
  progress,
  failures,
  onExport,
  onCancel,
  auto,
}: ExportPanelProps) {
  const [scope, setScope] = useState<ExportScope>({ kind: "current" });
  const [destination, setDestination] = useState("Exported");
  const [groupByRating, setGroupByRating] = useState(false);

  const scoped = resolveScope(scope, images, currentId, selection);
  // Grouped runs go best-first so each folder finishes as a unit.
  const ids = groupByRating ? orderByRating(scoped, images) : scoped;
  const running = progress !== null;

  // The folders in the order they will actually complete, so the layout *and*
  // the sequence are visible before committing an hour to it.
  const byId = new Map(images.map((image) => [image.id, image]));
  const folders = groupByRating
    ? [...new Set(ids.map((id) => ratingFolder(byId.get(id)?.rating ?? 0)))]
    : [];

  const options: { label: string; value: ExportScope }[] = [
    { label: "This photo", value: { kind: "current" } },
    { label: `Selected (${selection.size})`, value: { kind: "selection" } },
    { label: "Picked ✓", value: { kind: "picked" } },
    { label: "★★★+", value: { kind: "rated", minimum: 3 } },
    { label: "★★★★+", value: { kind: "rated", minimum: 4 } },
    { label: "Everything", value: { kind: "all" } },
  ];

  const isCurrent = (value: ExportScope) =>
    value.kind === scope.kind &&
    (value.kind !== "rated" || (scope.kind === "rated" && value.minimum === scope.minimum));

  return (
    <div className="panel exporter">
      <div className="exporter__head">Export</div>

      <label className="exporter__group">
        <input
          type="checkbox"
          checked={auto.enabled}
          onChange={(event) => auto.onToggle(event.target.checked)}
        />
        Export as I go
      </label>
      <p className="exporter__hint">
        Every photo you mark with <strong>✓</strong> ({"P"}) is written in the
        background, filed by rating, while you carry on editing.
      </p>

      {auto.enabled && (
        <>
          <label className="exporter__dest">
            Folder
            <input
              type="text"
              value={auto.destination}
              onChange={(event) => auto.onDestinationChange(event.target.value)}
              placeholder="Exported"
              spellCheck={false}
            />
          </label>
          <p className="exporter__status">
            {auto.active
              ? `Writing ${auto.active}…`
              : auto.pending > 0
                ? `${auto.pending} waiting`
                : "Nothing waiting"}
            {auto.done > 0 && ` · ${auto.done} done`}
          </p>
          {auto.failures.length > 0 && (
            <div className="exporter__failures">
              <strong>{auto.failures.length} could not be written</strong>
              <ul>
                {auto.failures.slice(0, 3).map((failure) => (
                  <li key={failure.id}>
                    {failure.id}: {failure.error}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <div className="exporter__rule" />

      <div className="exporter__scopes">
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            className={isCurrent(option.value) ? "is-active" : ""}
            onClick={() => setScope(option.value)}
            disabled={running}
          >
            {option.label}
          </button>
        ))}
      </div>

      <label className="exporter__dest">
        Folder
        <input
          type="text"
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
          placeholder="Exported"
          disabled={running}
          spellCheck={false}
        />
      </label>
      <p className="exporter__hint">Created inside your photo folder. Existing files are never overwritten.</p>

      <label className="exporter__group">
        <input
          type="checkbox"
          checked={groupByRating}
          onChange={(event) => setGroupByRating(event.target.checked)}
          disabled={running}
        />
        Separate by rating
      </label>
      {folders.length > 0 && (
        <p className="exporter__hint">
          {destination.trim() || "Exported"}/ → {folders.join(" → ")}
          <br />
          Finished in that order, so you can start on one while the rest runs.
        </p>
      )}

      {running ? (
        <>
          <div className="exporter__progress">
            <div
              className="exporter__bar"
              style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }}
            />
          </div>
          <p className="exporter__status">
            {progress.done}/{progress.total} · {progress.currentId} · {progress.detail}
          </p>
          <button type="button" onClick={onCancel}>
            Stop after this photo
          </button>
        </>
      ) : (
        <button
          type="button"
          className="primary exporter__go"
          onClick={() => onExport(ids, destination, groupByRating)}
          disabled={ids.length === 0}
        >
          Export {ids.length} photo{ids.length === 1 ? "" : "s"}
        </button>
      )}

      {failures.length > 0 && (
        <div className="exporter__failures">
          <strong>{failures.length} could not be exported</strong>
          <ul>
            {failures.slice(0, 5).map((failure) => (
              <li key={failure.id}>
                {failure.id}: {failure.error}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
