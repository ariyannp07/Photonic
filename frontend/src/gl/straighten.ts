/**
 * Straightening by dragging a rail along the edge of the picture.
 *
 * A slider in the sidebar puts your hand a foot away from the thing you are
 * judging. Levelling a horizon is a matter of a tenth of a degree, watched
 * closely, so the control belongs on the photo.
 *
 * Two rails, one along the bottom and one up the side, both driving the same
 * angle. Which you reach for depends on what the photograph gives you to level
 * against: a sea horizon, or the edge of a building.
 */

export const MAX_ANGLE = 45;

/**
 * How far a drag turns the picture.
 *
 * Deliberately slow. At this gearing a full sweep across a 700px photo is
 * about 40°, and a 10px nudge is a sixth of a degree — which is the size of
 * correction this control exists for.
 */
export const PIXELS_PER_DEGREE = 17;

export type RailAxis = "horizontal" | "vertical";

function clampAngle(angle: number): number {
  return Math.min(Math.max(angle, -MAX_ANGLE), MAX_ANGLE);
}

/**
 * The angle after dragging a rail by some pixels.
 *
 * The sense of each rail is "grab that edge of the picture and move it". Pull
 * the bottom rail right and the bottom of the frame goes right; pull the side
 * rail down and the right of the frame goes down. Those are opposite
 * rotational directions, which is exactly why it feels like handling the
 * photograph rather than operating a control.
 */
export function angleFromDrag(startAngle: number, deltaPixels: number, axis: RailAxis): number {
  const sense = axis === "horizontal" ? -1 : 1;
  return clampAngle(startAngle + (sense * deltaPixels) / PIXELS_PER_DEGREE);
}

/**
 * How far to slide the ruler's tick pattern so the current angle sits under
 * the fixed centre marker.
 *
 * The ticks are a repeating pattern rather than a list of elements, so the
 * scale can run past ±45° without the DOM knowing how long the rail is.
 */
export function rulerOffset(angle: number, axis: RailAxis): number {
  const sense = axis === "horizontal" ? 1 : -1;
  const offset = -sense * angle * PIXELS_PER_DEGREE;
  // Negative zero is a true value of this function and a nuisance everywhere
  // it lands, so it does not leave here.
  return offset === 0 ? 0 : offset;
}

/** Reading shown beside the rail. Zero is written plainly, not as "0.0°". */
export function formatAngle(angle: number): string {
  if (Math.abs(angle) < 0.05) return "Level";
  return `${angle > 0 ? "+" : "−"}${Math.abs(angle).toFixed(1)}°`;
}
