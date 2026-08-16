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
import re
import subprocess
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import ValidationError

from .schemas import (
    RANGES,
    Adjustments,
    Edit,
    LinearGeom,
    Mask,
    RadialGeom,
)

logger = logging.getLogger(__name__)

CLAUDE_BINARY = "claude"
# Opus reads a photograph and picks values noticeably better than smaller
# models, and chat runs one interactive call at a time rather than in a fleet,
# so the per-call cost is not the constraint here.
DEFAULT_MODEL = "opus"
DEFAULT_TIMEOUT_SECONDS = 180
MAX_EXPLANATION_CHARS = 400
MAX_PROPOSED_MASKS = 2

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
class VisionSuggestion:
    changes: dict[str, float]
    explanation: str
    masks: list[Mask] = field(default_factory=list)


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
    return Mask(
        id=f"ai-{uuid.uuid4().hex[:8]}",
        name=str(name)[:40] if isinstance(name, str) and name else "Suggested",
        geometry=geometry,
        adjustments=adjustments,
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

    masks: list[Mask] = []
    for raw_mask in payload.get("masks") or []:
        mask = _coerce_mask(raw_mask)
        if mask is not None:
            masks.append(mask)
        if len(masks) >= MAX_PROPOSED_MASKS:
            break

    return VisionSuggestion(
        changes=_coerce_changes(payload.get("changes")),
        explanation=explanation[:MAX_EXPLANATION_CHARS].strip(),
        masks=masks,
    )


def apply_suggestion(edit: Edit, suggestion: VisionSuggestion) -> Edit:
    """Return a new Edit with the suggestion applied. The input is untouched."""
    global_fields = set(type(edit.globals).model_fields)
    updates = {k: v for k, v in suggestion.changes.items() if k in global_fields}

    new_globals = edit.globals.model_copy(update=updates)
    new_masks = [*edit.masks, *suggestion.masks]

    return edit.model_copy(update={"globals": new_globals, "masks": new_masks})


def _build_prompt(preview_path: Path, edit: Edit, request: str) -> str:
    current = {
        name: getattr(edit.globals, name)
        for name in RANGES
        if hasattr(edit.globals, name) and getattr(edit.globals, name) != 0
    }

    return f"""Read the image at {preview_path.name} — it is the photo as it currently looks with the edit applied.

The photographer says: "{request}"

Adjustments already applied (everything else is at 0):
{json.dumps(current, indent=2) if current else "  none — this is the unedited photo"}

Available parameters, with units and ranges:
{PARAM_GUIDE}

Reply with ONE JSON object:
{{
  "changes": {{ "<parameter>": <number>, ... }},
  "explanation": "<one short sentence, plain language>",
  "masks": []
}}

`changes` holds ABSOLUTE target values, not deltas, and only the parameters you
are deliberately changing.

If the request is about a specific REGION rather than the whole image (the sky,
a face, a corner), add up to {MAX_PROPOSED_MASKS} entries to `masks` instead of
over-adjusting globally:
  {{"kind": "linear", "name": "Sky", "x": 0.5, "y": 0.3, "angle": 0, "width": 0.4,
    "adjustments": {{"exposure": -0.4}}}}
  {{"kind": "radial", "name": "Face", "cx": 0.5, "cy": 0.45, "rx": 0.2, "ry": 0.25,
    "adjustments": {{"exposure": 0.5}}}}
Coordinates are fractions of the frame: (0,0) is top-left, (1,1) bottom-right.
For `linear`, angle 0 means the gradient fades downward from the top."""


def suggest(
    preview_path: Path,
    edit: Edit,
    request: str,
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
            _build_prompt(local_preview, edit, request.strip()),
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
