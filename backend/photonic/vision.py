"""Natural-language editing, routed through the locally installed `claude` CLI.

This uses the user's existing Claude Code authentication rather than a separate
API key, by invoking the CLI in headless mode and reading its JSON result.

Two things are load-bearing:

  * **Ranges and units belong in the prompt.** Asked for "exposure" without
    units, the model returns 15 — reading it as a percentage rather than EV
    stops. Naming the unit and range fixes it at the source.
  * **Everything is clamped anyway.** Model output is untrusted data. It is
    parsed, filtered to known parameters, coerced to numbers, and clamped before
    it can reach the renderer. Nothing from the CLI is ever executed.

The result is a *diff* the user sees applied to the sliders, not a finished edit.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import ValidationError

from typing import Literal

from .schemas import (
    MAX_MASKS,
    RANGES,
    Adjustments,
    Edit,
    MAX_POLYGON_POINTS,
    FullGeom,
    LinearGeom,
    LumaRange,
    Mask,
    PolygonGeom,
    PolygonPoint,
    RadialGeom,
)

logger = logging.getLogger(__name__)

CLAUDE_BINARY = "claude"
# Opus reads a photograph and picks values noticeably better than smaller
# models, and chat runs one interactive call at a time rather than in a fleet,
# so the per-call cost is not the constraint here.
#
# Overridable because that reasoning is about *this* author's budget, not
# everyone's: someone paying per token against the API may well prefer a
# cheaper model to no chat at all.
DEFAULT_MODEL = os.environ.get("PHOTONIC_VISION_MODEL", "").strip() or "opus"
DEFAULT_TIMEOUT_SECONDS = 180
MAX_EXPLANATION_CHARS = 400
# Enough to set up a face and a sky in one go, or refine two existing masks,
# without letting a single reply rewrite the whole stack.
MAX_MASK_OPS = 4
MAX_NOTES_CHARS = 4000

# Guidance the model needs to produce in-domain values. Ordering matches the UI.
PARAM_GUIDE = """\
exposure     EV stops, -5..5. Most edits sit between -1.0 and +1.0. NOT a percentage.
contrast     -100..100
highlights   -100..100. Negative recovers blown highlights.
shadows      -100..100. Positive opens up dark areas.
whites       -100..100
blacks       -100..100. Positive lifts blacks for a faded look.
temperature  -100..100. Positive is warmer/yellower, negative cooler/bluer.
tint         -100..100. Positive magenta, negative green.
vibrance     -100..100. Lifts muted colours, protects skin.
saturation   -100..100. Affects everything equally; prefer vibrance.
clarity      -100..100. Midtone local contrast.
dehaze       -100..100
sharpen      0..100
denoise      0..100
vignette     -100..100. Negative darkens corners.
grain        0..100"""

_SYSTEM_PROMPT = (
    "You are a photo-editing assistant for a RAW editor. "
    "You reply with exactly ONE JSON object and nothing else: no prose, no "
    "markdown fences, no explanation outside the JSON. "
    "You adjust only what the user asked for; leave everything else out of "
    "`changes`. Prefer small, tasteful moves over dramatic ones."
)


class VisionError(Exception):
    """Raised when the assistant cannot produce a usable suggestion."""


@dataclass(frozen=True)
class MaskOp:
    """One change to the mask stack.

    Editing existing masks — rather than only appending new ones — is what lets
    a conversation continue: "make her a bit warmer still" has to reach the mask
    already on her face, not add a sixth one on top of it.
    """

    action: Literal["create", "update", "delete"]
    mask_id: str | None = None
    mask: Mask | None = None
    adjustments: dict[str, float] = field(default_factory=dict)
    name: str | None = None
    note: str | None = None


@dataclass(frozen=True)
class VisionSuggestion:
    changes: dict[str, float]
    explanation: str
    masks: list[Mask] = field(default_factory=list)
    mask_ops: list[MaskOp] = field(default_factory=list)
    notes: str | None = None


def _clamp(name: str, value: float) -> float:
    low, high = RANGES[name]
    return max(low, min(high, float(value)))


def _coerce_changes(raw: object) -> dict[str, float]:
    """Keep only known, numeric, in-range parameters."""
    if not isinstance(raw, dict):
        return {}

    changes: dict[str, float] = {}
    for name, value in raw.items():
        if name not in RANGES or isinstance(value, bool):
            continue
        if not isinstance(value, (int, float)):
            continue
        changes[name] = _clamp(name, value)
    return changes


def _coerce_mask(raw: object) -> Mask | None:
    """Build a Mask from a loosely-specified proposal, or None if unusable."""
    if not isinstance(raw, dict):
        return None

    kind = raw.get("kind")
    adjustments_raw = _coerce_changes(raw.get("adjustments"))
    adjustment_fields = set(Adjustments.model_fields)
    adjustments = Adjustments.model_validate(
        {k: v for k, v in adjustments_raw.items() if k in adjustment_fields}
    )

    try:
        if kind == "radial":
            geometry = RadialGeom(
                cx=float(raw.get("cx", 0.5)),
                cy=float(raw.get("cy", 0.5)),
                rx=float(raw.get("rx", 0.3)),
                ry=float(raw.get("ry", 0.3)),
                angle=float(raw.get("angle", 0.0)),
            )
        elif kind == "full":
            # Selected by brightness, not position: "the lamps", "the shade".
            geometry = FullGeom()
        elif kind == "polygon":
            raw_points = raw.get("points")
            if not isinstance(raw_points, list) or len(raw_points) < 3:
                return None
            points = [
                PolygonPoint(x=float(item[0]), y=float(item[1]))
                for item in raw_points[:MAX_POLYGON_POINTS]
                if isinstance(item, (list, tuple)) and len(item) >= 2
            ]
            if len(points) < 3:
                return None
            geometry = PolygonGeom(points=points)
        elif kind == "linear":
            geometry = LinearGeom(
                x=float(raw.get("x", 0.5)),
                y=float(raw.get("y", 0.5)),
                angle=float(raw.get("angle", 0.0)),
                width=float(raw.get("width", 0.3)),
            )
        else:
            return None
    except (TypeError, ValueError, ValidationError):
        return None

    name = raw.get("name")
    note = raw.get("note")

    # A brightness-range mask without a range is just a global adjustment in
    # disguise, so give it a sensible one if the model omitted it.
    luma_range = None
    raw_range = raw.get("range")
    if isinstance(raw_range, dict):
        try:
            luma_range = LumaRange(
                low=float(raw_range.get("low", 0.0)),
                high=float(raw_range.get("high", 1.0)),
                softness=float(raw_range.get("softness", 0.25)),
            )
        except (TypeError, ValueError, ValidationError):
            luma_range = None
    if geometry.kind == "full" and luma_range is None:
        luma_range = LumaRange(low=0.55, high=1.0, softness=0.25)

    return Mask(
        id=f"ai-{uuid.uuid4().hex[:8]}",
        name=str(name)[:40] if isinstance(name, str) and name else "Suggested",
        geometry=geometry,
        adjustments=adjustments,
        luma_range=luma_range,
        feather=0.0 if geometry.kind == "full" else 60.0,
        note=str(note)[:300] if isinstance(note, str) else "",
    )


def _coerce_mask_op(raw: object) -> MaskOp | None:
    """Read one mask instruction: create, update or delete."""
    if not isinstance(raw, dict):
        return None

    action = raw.get("op", "create")
    if action not in ("create", "update", "delete"):
        return None

    if action == "create":
        mask = _coerce_mask(raw)
        return MaskOp(action="create", mask=mask) if mask else None

    mask_id = raw.get("id")
    if not isinstance(mask_id, str) or not mask_id:
        return None

    if action == "delete":
        return MaskOp(action="delete", mask_id=mask_id)

    name = raw.get("name")
    note = raw.get("note")
    return MaskOp(
        action="update",
        mask_id=mask_id,
        adjustments=_coerce_changes(raw.get("adjustments")),
        name=str(name)[:40] if isinstance(name, str) and name else None,
        note=str(note)[:300] if isinstance(note, str) else None,
    )


def _extract_json_object(text: str) -> dict:
    """Pull the first JSON object out of a possibly chatty reply."""
    stripped = re.sub(r"^\s*```(?:json)?|```\s*$", "", text.strip(), flags=re.MULTILINE)

    start = stripped.find("{")
    end = stripped.rfind("}")
    if start == -1 or end == -1 or end < start:
        raise VisionError("the assistant did not return any JSON")

    try:
        parsed = json.loads(stripped[start : end + 1])
    except json.JSONDecodeError as exc:
        raise VisionError(f"the assistant returned malformed JSON: {exc}") from exc

    if not isinstance(parsed, dict):
        raise VisionError("the assistant did not return a JSON object")
    return parsed


def parse_result(text: str) -> VisionSuggestion:
    """Turn raw model output into a validated, clamped suggestion."""
    payload = _extract_json_object(text)

    explanation = payload.get("explanation", "")
    if not isinstance(explanation, str):
        explanation = ""

    ops: list[MaskOp] = []
    for raw_mask in payload.get("masks") or []:
        op = _coerce_mask_op(raw_mask)
        if op is not None:
            ops.append(op)
        if len(ops) >= MAX_MASK_OPS:
            break

    raw_notes = payload.get("notes")
    notes = str(raw_notes)[:MAX_NOTES_CHARS].strip() if isinstance(raw_notes, str) else None

    return VisionSuggestion(
        changes=_coerce_changes(payload.get("changes")),
        explanation=explanation[:MAX_EXPLANATION_CHARS].strip(),
        masks=[op.mask for op in ops if op.action == "create" and op.mask is not None],
        mask_ops=ops,
        notes=notes,
    )


def apply_suggestion(edit: Edit, suggestion: VisionSuggestion) -> Edit:
    """Return a new Edit with the suggestion applied. The input is untouched."""
    global_fields = set(type(edit.globals).model_fields)
    updates = {k: v for k, v in suggestion.changes.items() if k in global_fields}
    new_globals = edit.globals.model_copy(update=updates)

    masks = list(edit.masks)
    by_id = {mask.id: index for index, mask in enumerate(masks)}
    adjustment_fields = set(Adjustments.model_fields)

    for op in suggestion.mask_ops:
        if op.action == "create":
            if op.mask is not None and len(masks) < MAX_MASKS:
                masks.append(op.mask)
            continue

        index = by_id.get(op.mask_id or "")
        if index is None:
            continue  # A stale or invented id is ignored, not an error.

        if op.action == "delete":
            masks[index] = None  # type: ignore[call-overload]
            continue

        current = masks[index]
        if current is None:
            continue

        patch: dict[str, object] = {}
        if op.adjustments:
            merged = {k: v for k, v in op.adjustments.items() if k in adjustment_fields}
            patch["adjustments"] = current.adjustments.model_copy(update=merged)
        if op.name:
            patch["name"] = op.name
        if op.note is not None:
            patch["note"] = op.note
        if patch:
            masks[index] = current.model_copy(update=patch)

    surviving = [mask for mask in masks if mask is not None]
    return edit.model_copy(update={"globals": new_globals, "masks": surviving})


def _describe_masks(edit: Edit) -> str:
    if not edit.masks:
        return "  none yet"

    lines = []
    for mask in edit.masks:
        kind = mask.geometry.kind
        where = ""
        if kind == "radial":
            where = f" at ({mask.geometry.cx:.2f}, {mask.geometry.cy:.2f}) size {mask.geometry.rx:.2f}x{mask.geometry.ry:.2f}"
        elif kind == "linear":
            where = f" from y={mask.geometry.y:.2f} angle {mask.geometry.angle:.0f}°"
        elif kind == "full" and mask.luma_range:
            where = f" brightness {mask.luma_range.low:.2f}–{mask.luma_range.high:.2f}"

        active = {
            name: value
            for name, value in mask.adjustments.model_dump().items()
            if value != 0
        }
        note = f'\n      note: "{mask.note}"' if mask.note else ""
        lines.append(
            f'  id={mask.id}  "{mask.name}"  [{kind}{where}]'
            f"\n      adjustments: {json.dumps(active) if active else 'none'}{note}"
        )
    return "\n".join(lines)


def _build_prompt(preview_path: Path, edit: Edit, request: str, notes: str = "") -> str:
    current = {
        name: getattr(edit.globals, name)
        for name in RANGES
        if hasattr(edit.globals, name) and getattr(edit.globals, name) != 0
    }

    notes_block = notes.strip() or "  (empty)"

    return f"""Read the image at {preview_path.name} — it is the photo as it currently looks with the edit applied.

The photographer says: "{request}"

Adjustments already applied (everything else is at 0):
{json.dumps(current, indent=2) if current else "  none — this is the unedited photo"}

Masks currently on this photo:
{_describe_masks(edit)}

Your notes on this photo:
{notes_block}

Available parameters, with units and ranges:
{PARAM_GUIDE}

Reply with ONE JSON object:
{{
  "changes": {{ "<parameter>": <number>, ... }},
  "masks": [ ... ],
  "notes": "<optional>",
  "explanation": "<one short sentence, plain language>"
}}

`changes` holds ABSOLUTE target values, not deltas, and only the parameters you
are deliberately changing globally.

MASKS — work mask by mask. Up to {MAX_MASK_OPS} operations per reply.

If the request concerns a REGION rather than the whole frame (the sky, a face,
the lamps, the foreground), use a mask instead of over-adjusting globally.

Create one:
  {{"op": "create", "kind": "radial", "name": "Her face", "cx": 0.5, "cy": 0.45,
    "rx": 0.2, "ry": 0.25, "adjustments": {{"exposure": 0.5}},
    "note": "keep her luminous and slightly cooler than the venue"}}
  {{"op": "create", "kind": "linear", "name": "Sky", "x": 0.5, "y": 0.3,
    "angle": 0, "width": 0.4, "adjustments": {{"exposure": -0.4}}}}
  {{"op": "create", "kind": "full", "name": "Lamps",
    "range": {{"low": 0.62, "high": 1.0, "softness": 0.25}},
    "adjustments": {{"temperature": 18}}, "note": "amber, must not blow out"}}

Change one that already exists — prefer this over piling on a new mask when the
user is refining something you or they already set up:
  {{"op": "update", "id": "<id from the list above>",
    "adjustments": {{"exposure": 0.7}}, "note": "warmer still, per follow-up"}}

Remove one:
  {{"op": "delete", "id": "<id>"}}

Trace an outline when the thing you want has a shape the other mask types would
either miss or spill over — a building against sky, a plate on a table, one
person in a group:
  {{"op": "create", "kind": "polygon", "name": "Mosque",
    "points": [[0.61, 0.44], [0.70, 0.38], [0.78, 0.44], [0.78, 0.60], [0.61, 0.60]],
    "adjustments": {{"exposure": 0.3, "clarity": 10}},
    "note": "the dome and minarets, not the hillside"}}
Read the outline off the photo you were given: 3–{MAX_POLYGON_POINTS} points as
[x, y] pairs, in order around the shape, closing automatically. Follow the real
edges of the thing rather than drawing a loose box around it — the point of an
outline is that it excludes what a rough shape would have caught.

`kind` is one of: radial (an oval — a face, a lamp, a subject), linear (a
gradient from an edge — skies, foregrounds), polygon (an outline you trace),
full (selected purely by brightness, needs `range` — "only the lamps").
Coordinates are fractions of the frame: (0,0) top-left, (1,1) bottom-right.
For `linear`, angle 0 fades downward from the top.
Mask `adjustments` are ABSOLUTE values for that mask, not deltas.

NOTES — optional, and yours to keep. `notes` replaces the block above wholesale,
so include anything worth keeping. Use it for what the photograph is, what it
should feel like, and what you have already tried and rejected; it is read back
to you every time this photo is opened, including in a later session. Per-mask
`note` fields do the same job for one mask, so you can tell five radials apart.
Leave `notes` out entirely if you have nothing to add — an empty or careless
note is worse than none."""


def suggest(
    preview_path: Path,
    edit: Edit,
    request: str,
    notes: str = "",
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    model: str = DEFAULT_MODEL,
) -> VisionSuggestion:
    """Ask the assistant for parameter changes matching `request`.

    Runs the CLI in a temporary working directory containing only the preview
    image, with MCP servers and project settings disabled. That is both cheaper
    (roughly half the tokens of a default invocation) and tighter, since the
    session can see nothing but the one image it is meant to look at.
    """
    if not request.strip():
        raise VisionError("say what you would like changed")
    if not preview_path.exists():
        raise VisionError("preview image is missing")

    with tempfile.TemporaryDirectory(prefix="photonic-vision-") as workdir:
        work = Path(workdir)
        local_preview = work / preview_path.name
        local_preview.write_bytes(preview_path.read_bytes())
        (work / "mcp.json").write_text('{"mcpServers":{}}', encoding="utf-8")
        (work / "settings.json").write_text(
            '{"enableAllProjectMcpServers":false}', encoding="utf-8"
        )

        command = [
            CLAUDE_BINARY,
            "-p",
            "--output-format", "json",
            "--model", model,
            "--allowedTools", "Read",
            "--permission-mode", "dontAsk",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--mcp-config", "mcp.json",
            "--settings", "settings.json",
            "--system-prompt", _SYSTEM_PROMPT,
            _build_prompt(local_preview, edit, request.strip(), notes),
        ]

        try:
            completed = subprocess.run(
                command,
                cwd=work,
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
        except FileNotFoundError as exc:
            raise VisionError(
                "the `claude` CLI was not found on PATH; chat is unavailable"
            ) from exc
        except subprocess.TimeoutExpired as exc:
            raise VisionError(f"the assistant timed out after {timeout}s") from exc

    if completed.returncode != 0:
        logger.warning("claude CLI exited %s: %s", completed.returncode, completed.stderr[:400])
        raise VisionError("the assistant could not be reached")

    try:
        envelope = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise VisionError("the assistant returned an unreadable response") from exc

    if envelope.get("is_error") or "result" not in envelope:
        raise VisionError("the assistant reported an error")

    suggestion = parse_result(str(envelope["result"]))
    logger.info(
        "vision suggestion: %d changes, %d masks, cost $%.4f",
        len(suggestion.changes),
        len(suggestion.masks),
        envelope.get("total_cost_usd", 0.0),
    )
    return suggestion
