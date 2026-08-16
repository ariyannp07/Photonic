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
  onExport: (ids: string[], destination: string) => void;
  onCancel: () => void;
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
}: ExportPanelProps) {
  const [scope, setScope] = useState<ExportScope>({ kind: "current" });
  const [destination, setDestination] = useState("Exported");

  const ids = resolveScope(scope, images, currentId, selection);
  const running = progress !== null;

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
          onClick={() => onExport(ids, destination)}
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
