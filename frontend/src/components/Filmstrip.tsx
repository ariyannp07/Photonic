/** The strip of every photo in the folder.
 *
 * Thumbnails come from the RAW's embedded preview, so a 111-image folder is
 * browsable immediately rather than after a hundred full decodes.
 */

import { api } from "../api";
import type { ImageSummary } from "../types";

interface FilmstripProps {
  images: ImageSummary[];
  currentId: string | null;
  selection: Set<string>;
  onSelect: (id: string) => void;
  onToggleSelect: (id: string) => void;
}

export function Filmstrip({
  images,
  currentId,
  selection,
  onSelect,
  onToggleSelect,
}: FilmstripProps) {
  return (
    <div className="filmstrip">
      {images.map((image) => {
        const isCurrent = image.id === currentId;
        const isSelected = selection.has(image.id);
        return (
          <button
            key={image.id}
            type="button"
            className={`frame ${isCurrent ? "is-current" : ""} ${isSelected ? "is-selected" : ""}`}
            onClick={(event) => {
              // Cmd/Ctrl-click builds a selection for copying a look across
              // many frames without leaving the current photo.
              if (event.metaKey || event.ctrlKey) onToggleSelect(image.id);
              else onSelect(image.id);
            }}
            title={image.id}
          >
            <img src={api.thumbUrl(image.id)} alt={image.id} loading="lazy" />
            <span className="frame__id">{image.id}</span>
            {image.edited && <span className="frame__badge" title="Edited" />}
            {!image.has_raw && <span className="frame__jpeg">JPEG</span>}
          </button>
        );
      })}
    </div>
  );
}
