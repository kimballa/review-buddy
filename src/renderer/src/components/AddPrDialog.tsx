// Modal dialog for adding PRs by number or GitHub PR or stack URL.

import { useState } from "react";
import type { FormEvent, ReactElement } from "react";
import type { AddPrResult } from "../../../shared/types";

/** Props for the add-PR dialog. */
export interface AddPrDialogProps {
  /** Configured default repository, shown as a hint. */
  defaultRepo: string;
  /** Closes the dialog; receives the result on success. */
  onClose: (added?: Extract<AddPrResult, { ok: true }>) => void;
}

/**
 * Renders the add-PR dialog and submits input to the main process.
 *
 * @param props Default repo and close handler.
 * @returns The dialog overlay.
 */
export function AddPrDialog({ defaultRepo, onClose }: AddPrDialogProps): ReactElement {
  const [input, setInput] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    const result: AddPrResult = await window.reviewBuddy.addPr(input);
    setBusy(false);
    if (result.ok) onClose(result);
    else setError(result.error);
  }

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-pr-title"
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => event.key === "Escape" && onClose()}
      >
        <h2 id="add-pr-title">Track pull requests</h2>
        <p>
          Paste a GitHub PR or stack URL, or type a PR number for{" "}
          <span className="mono">{defaultRepo || "(no default_repo set)"}</span>.
        </p>
        <input
          autoFocus
          value={input}
          placeholder="1412  or  https://github.com/owner/repo/pull/1412"
          aria-label="PR number or GitHub PR or stack URL"
          onChange={(event) => {
            setInput(event.target.value);
            setError("");
          }}
        />
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button type="button" className="btn" onClick={() => onClose()}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !input.trim()}>
            {busy ? "Fetching…" : "Add"}
          </button>
        </div>
      </form>
    </div>
  );
}
