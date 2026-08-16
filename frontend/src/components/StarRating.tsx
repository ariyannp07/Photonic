/** Star rating plus pick/reject, the two things a cull actually needs.
 *
 * Clicking the star you already have clears the rating, which is how every
 * photo tool behaves and saves reaching for the 0 key.
 */

import { MAX_RATING, type PhotoFlag } from "../types";

interface StarRatingProps {
  rating: number;
  flag: PhotoFlag;
  disabled?: boolean;
  onRate: (rating: number) => void;
  onFlag: (flag: PhotoFlag) => void;
}

export function StarRating({ rating, flag, disabled, onRate, onFlag }: StarRatingProps) {
  return (
    <div className="rating">
      <div className="rating__stars" role="group" aria-label="Rating">
        {Array.from({ length: MAX_RATING }, (_, index) => {
          const value = index + 1;
          const filled = value <= rating;
          return (
            <button
              key={value}
              type="button"
              className={`rating__star ${filled ? "is-filled" : ""}`}
              disabled={disabled}
              onClick={() => onRate(rating === value ? 0 : value)}
              title={`${value} star${value === 1 ? "" : "s"}`}
              aria-label={`${value} stars`}
            >
              {filled ? "★" : "☆"}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        className={`rating__flag ${flag === "pick" ? "is-pick" : ""}`}
        disabled={disabled}
        onClick={() => onFlag(flag === "pick" ? "none" : "pick")}
        title="Pick (P)"
      >
        ✓
      </button>
      <button
        type="button"
        className={`rating__flag ${flag === "reject" ? "is-reject" : ""}`}
        disabled={disabled}
        onClick={() => onFlag(flag === "reject" ? "none" : "reject")}
        title="Reject (X) — marks it only, nothing is deleted"
      >
        ✕
      </button>
    </div>
  );
}
