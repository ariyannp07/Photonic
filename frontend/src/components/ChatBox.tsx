/**
 * Describe the photo you want in words.
 *
 * The suggestion is shown as a list of the sliders that moved, and one Undo
 * reverts the whole thing. That is deliberate: the failure mode of "let the
 * model finish the photo" is that you cannot see what it did or take back one
 * part of it. Here it proposes, you keep or discard.
 */

import { useState } from "react";
import type { ChatResult } from "../types";

interface ChatBoxProps {
  disabled: boolean;
  onSend: (request: string) => Promise<ChatResult>;
  onUndo: () => void;
}

const EXAMPLES = [
  "brighter and warmer, lift the shadows",
  "hold the sky down, open up the foreground",
  "make it feel like golden hour",
  "cooler and cleaner, less orange in the skin",
];

export function ChatBox({ disabled, onSend, onUndo }: ChatBoxProps) {
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ChatResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (text: string) => {
    if (!text.trim() || busy || disabled) return;
    setBusy(true);
    setError(null);
    try {
      const response = await onSend(text.trim());
      setResult(response);
      setRequest("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "the assistant could not be reached");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(request);
        }}
      >
        <textarea
          value={request}
          onChange={(event) => setRequest(event.target.value)}
          placeholder="Describe how you want this photo to look…"
          rows={2}
          disabled={disabled || busy}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit(request);
            }
          }}
        />
        <button type="submit" disabled={disabled || busy || !request.trim()}>
          {busy ? "Looking at the photo…" : "Apply"}
        </button>
      </form>

      {!result && !error && !busy && (
        <div className="chat__examples">
          {EXAMPLES.map((example) => (
            <button key={example} type="button" onClick={() => void submit(example)} disabled={disabled}>
              {example}
            </button>
          ))}
        </div>
      )}

      {error && <p className="chat__error">{error}</p>}

      {result && (
        <div className="chat__result">
          <p className="chat__explanation">{result.explanation}</p>
          <ul className="chat__changes">
            {Object.entries(result.changes).map(([name, value]) => (
              <li key={name}>
                <span>{name}</span>
                <strong>{value > 0 ? "+" : ""}{value}</strong>
              </li>
            ))}
            {result.edit.masks.length > 0 && (
              <li>
                <span>masks added</span>
                <strong>{result.edit.masks.length}</strong>
              </li>
            )}
          </ul>
          <button
            type="button"
            className="linkbutton"
            onClick={() => {
              onUndo();
              setResult(null);
            }}
          >
            Undo this suggestion
          </button>
        </div>
      )}
    </div>
  );
}
