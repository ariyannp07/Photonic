/**
 * The prompts offered under the chat box.
 *
 * These have to belong to the photo in front of you. A fixed list is worse than
 * none: "make that face mask a bit cooler" under a picture of the moon teaches
 * you that the suggestions are decoration, and you stop reading them. So every
 * line here is earned by something true about this frame — a mask that exists,
 * highlights that are actually gone, a crop you actually made.
 *
 * Pure and local: no model call, nothing fetched. It runs on what the app
 * already knows the moment a photo opens.
 */

import { isFullFrame } from "./gl/crop";
import type { ToneReading } from "./photoTone";
import type { Edit } from "./types";

export const MAX_SUGGESTIONS = 4;

export interface SuggestionContext {
  /** Null when no photo is open, which is the only case that yields nothing. */
  edit: Edit | null;
  tone: ToneReading | null;
  notes: string;
  /** Display name of the applied recipe, if any. */
  recipeName: string | null;
  portrait: boolean;
}

/** Masks are named by the user or the assistant; keep the name readable inline. */
function maskLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "mask";
  return /^[A-Z]{2,}/.test(trimmed) ? trimmed : trimmed.toLowerCase();
}

/**
 * Refinements for masks already on the photo, newest first — the one you just
 * placed is the one you are still thinking about.
 */
function maskSuggestions(edit: Edit): string[] {
  const active = edit.masks.filter((mask) => mask.enabled);
  if (active.length === 0) return [];

  return active
    .slice(-2)
    .reverse()
    .flatMap((mask, index) => {
      const label = maskLabel(mask.name);
      return index === 0
        ? [`make the ${label} a touch cooler`, `blend the ${label} in more softly`]
        : [`ease off the ${label}`];
    });
}

/** Things worth asking for given how the frame actually reads right now. */
function toneSuggestions(tone: ToneReading): string[] {
  const lines: string[] = [];

  if (tone.clipping) lines.push("hold the brightest parts back without dulling it");
  if (tone.dark && tone.crushed) lines.push("open the shadows up, keep the blacks black");
  else if (tone.dark) lines.push("lift this overall, it's sitting too dark");
  if (tone.bright) lines.push("bring it down a touch, keep the glow");
  if (tone.flat) lines.push("give it more depth without crushing the shadows");
  if (tone.drab) lines.push("bring the colour up without making it look painted");
  if (tone.warm) lines.push("cool this down a little, it's very orange");
  if (tone.cool) lines.push("warm this up, it's gone blue");

  return lines;
}

/**
 * What to reach for when there is nothing specific to say — still shaped by the
 * frame, since where the light needs holding differs between a portrait and a
 * wide shot.
 */
function compositionSuggestion(portrait: boolean): string {
  return portrait
    ? "brighten the subject without lifting the background"
    : "hold the sky down and open the foreground up";
}

const GENERIC = [
  "make it punchier without looking processed",
  "give this a warmer, softer feel",
  "take everything back a little, it's overdone",
];

export function chatSuggestions(context: SuggestionContext): string[] {
  const { edit, tone, notes, recipeName, portrait } = context;
  if (!edit) return [];

  const masks = maskSuggestions(edit);
  const tones = tone ? toneSuggestions(tone) : [];

  const candidates = [
    ...masks.slice(0, 1),
    ...tones.slice(0, 2),
    ...(isFullFrame(edit.crop) ? [] : ["rebalance the light for this crop"]),
    ...masks.slice(1, 2),
    ...(masks.length === 0 ? [compositionSuggestion(portrait)] : []),
    ...(recipeName ? [`keep the ${maskLabel(recipeName)} look but ease it back`] : []),
    ...(notes.trim() ? ["take another pass, following my notes"] : []),
    ...tones.slice(2),
    ...masks.slice(2),
    ...GENERIC,
  ];

  return Array.from(new Set(candidates)).slice(0, MAX_SUGGESTIONS);
}
