/** The strip of every photo in the folder.
 *
 * Thumbnails come from the RAW's embedded preview, so a 111-image folder is
 * browsable immediately rather than after a hundred full decodes.
 */

import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { ImageSummary } from "../types";

export type FilmstripFilter = "all" | "picked" | "rated" | "edited" | "rejected";

export const FILTERS: { id: FilmstripFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "picked", label: "Picked" },
  { id: "rated", label: "Rated" },
  { id: "edited", label: "Edited" },
  { id: "rejected", label: "Rejected" },
];

export function applyFilter(images: ImageSummary[], filter: FilmstripFilter): ImageSummary[] {
  switch (filter) {
    case "picked":
      return images.filter((image) => image.flag === "pick");
    case "rated":
      return images.filter((image) => image.rating > 0 && image.flag !== "reject");
    case "edited":
      return images.filter((image) => image.edited);
    case "rejected":
      return images.filter((image) => image.flag === "reject");
    case "all":
      // Rejects stay visible under "All" — the flag is a note, not a deletion.
      return images;
  }
}

interface FilmstripProps {
  images: ImageSummary[];
  currentId: string | null;
  selection: Set<string>;
  onSelect: (id: string) => void;
  onToggleSelect: (id: string) => void;
  /** Which frames are scrolled into view — the best prediction of what gets
   *  clicked next, so the server decodes those first. */
  onVisibleChange?: (ids: string[]) => void;
}

export function Filmstrip({
  images,
  currentId,
  selection,
  onSelect,
  onToggleSelect,
  onVisibleChange,
}: FilmstripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef<Set<string>>(new Set());

  /**
   * Which frames have been on screen, and therefore may load their thumbnail.
   *
   * This is load-bearing for responsiveness, not just tidiness. A browser
   * allows about six connections per origin; mounting all 111 thumbnails at
   * once fills that queue, and the 30 MB proxy for the photo you just clicked
   * ends up behind them. Measured: a proxy fetch goes from 52 ms on an idle
   * pool to 2630 ms while the strip is loading — and worse as you keep
   * clicking. Only ever requesting what is visible keeps the pool free.
   */
  const [loadable, setLoadable] = useState<Set<string>>(new Set());

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;

    let timer: number | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        let grew = false;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.id;
          if (!id) continue;
          if (entry.isIntersecting) {
            visibleRef.current.add(id);
            grew = true;
          } else {
            visibleRef.current.delete(id);
          }
        }

        if (grew) {
          // Once a frame has been seen, keep its thumbnail — re-requesting on
          // every scroll back would recreate the very stampede this avoids.
          setLoadable((current) => {
            const next = new Set(current);
            for (const id of visibleRef.current) next.add(id);
            return next.size === current.size ? current : next;
          });
        }

        // Debounced: scrolling fires this continuously, and the server only
        // needs the resting position.
        window.clearTimeout(timer);
        timer = window.setTimeout(() => onVisibleChange?.([...visibleRef.current]), 150);
      },
      { root: strip, rootMargin: "300px" },
    );

    for (const frame of strip.querySelectorAll<HTMLElement>("[data-id]")) {
      observer.observe(frame);
    }

    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [images, onVisibleChange]);

  return (
    <div className="filmstrip" ref={stripRef}>
      {images.map((image) => {
        const isCurrent = image.id === currentId;
        const isSelected = selection.has(image.id);
        return (
          <div
            key={image.id}
            data-id={image.id}
            role="button"
            tabIndex={0}
            className={`frame ${isCurrent ? "is-current" : ""} ${isSelected ? "is-selected" : ""}`}
            onClick={(event) => {
              // Cmd/Ctrl-click still works for anyone who reaches for it, but
              // the visible checkbox below is what makes selection findable.
              if (event.metaKey || event.ctrlKey) onToggleSelect(image.id);
              else onSelect(image.id);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(image.id);
              }
            }}
            title={image.id}
          >
            <button
              type="button"
              className={`frame__check ${isSelected ? "is-on" : ""}`}
              onClick={(event) => {
                event.stopPropagation();
                onToggleSelect(image.id);
              }}
              title={isSelected ? "Remove from selection" : "Add to selection"}
              aria-label={isSelected ? "Remove from selection" : "Add to selection"}
            >
              {isSelected ? "✓" : ""}
            </button>
            {loadable.has(image.id) ? (
              <img src={api.thumbUrl(image.id)} alt={image.id} decoding="async" />
            ) : (
              <span className="frame__skeleton" aria-hidden />
            )}
            <span className="frame__id">
              {image.rating > 0 && <em className="frame__stars">{"★".repeat(image.rating)}</em>}
              {image.id}
            </span>
            {image.edited && <span className="frame__badge" title="Edited" />}
            {image.flag === "pick" && <span className="frame__flag is-pick" title="Picked">✓</span>}
            {image.flag === "reject" && (
              <span className="frame__flag is-reject" title="Rejected">✕</span>
            )}
            {!image.has_raw && <span className="frame__jpeg">JPEG</span>}
          </div>
        );
      })}
    </div>
  );
}
