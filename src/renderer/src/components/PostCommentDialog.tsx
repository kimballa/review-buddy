// Modal for editing and posting a PR comment, such as the agent's questions for the implementer.

import { useState } from "react";
import type { FormEvent, ReactElement } from "react";
import type { SaveResult } from "../../../shared/types";

/** Props for the post-comment dialog. */
export interface PostCommentDialogProps {
  /** Key of the PR the comment goes on. */
  prKey: string;
  /** Initial comment markdown, which the user may edit freely. */
  initialBody: string;
  /** Closes the dialog, whether the comment was posted or the user cancelled. */
  onClose: () => void;
}

/**
 * Shows a large editable text box and posts its content as a PR comment on confirmation.
 * Clicking outside never closes it, so an edited draft is not lost by accident.
 *
 * @param props PR key, initial text, and close handler.
 * @returns The dialog overlay.
 */
export function PostCommentDialog({ prKey, initialBody, onClose }: PostCommentDialogProps): ReactElement {
  const [body, setBody] = useState<string>(initialBody);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    setError("");
    const result: SaveResult = await window.reviewBuddy.postComment(prKey, body);
    setBusy(false);
    if (result.ok) onClose();
    else setError(result.error);
  }

  return (
    <div className="overlay">
      <form
        className="dialog post-comment"
        role="dialog"
        aria-modal="true"
        aria-labelledby="post-comment-title"
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => event.key === "Escape" && !busy && onClose()}
      >
        <h2 id="post-comment-title">Post a comment on the PR</h2>
        <p>This is posted to GitHub under your account. Edit it first if you like.</p>
        <textarea
          autoFocus
          value={body}
          aria-label="Comment (markdown)"
          onChange={(event) => {
            setBody(event.target.value);
            setError("");
          }}
        />
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !body.trim()}>
            {busy ? "Posting…" : "Post comment"}
          </button>
        </div>
      </form>
    </div>
  );
}
