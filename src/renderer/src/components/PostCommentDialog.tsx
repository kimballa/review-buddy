// Modal for editing and posting a PR comment, such as the agent's questions for the implementer.

import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, ReactElement } from "react";
import { COMMENT_OUTCOME_UNKNOWN, type CommentLocation } from "../../../shared/types";

/** Props for the post-comment dialog. */
export interface PostCommentDialogProps {
  /** Key of the PR the comment goes on. */
  prKey: string;
  prUrl: string;
  /** Initial comment markdown, which the user may edit freely. */
  initialBody: string;
  /** Diff location for an inline review comment. */
  location?: CommentLocation;
  /** Whether the PR is currently in view. Hidden editors keep their unsent drafts. */
  visible: boolean;
  /** Closes the dialog, whether the comment was posted or the user cancelled. */
  onClose: () => void;
}

/**
 * Shows a large editable text box and posts its content as a PR comment on confirmation.
 * Clicking outside never closes it, so an edited draft is not lost by accident.
 *
 * @param props PR key, initial text, and close handler.
 * @returns The modal dialog.
 */
export function PostCommentDialog({
  prKey,
  prUrl,
  initialBody,
  location,
  visible,
  onClose,
}: PostCommentDialogProps): ReactElement {
  const [body, setBody] = useState<string>(initialBody);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [confirmed, setConfirmed] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    if (!visible) return;
    const dialog = dialogRef.current!;
    dialog.showModal();
    textareaRef.current?.focus();
    return () => dialog.close();
  }, [visible]);

  const canPost = !busy && !uncertain && !!body.trim() && (!location || confirmed);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canPost) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.reviewBuddy.postComment(prKey, body, location);
      if (result.ok) onClose();
      else {
        setError(result.error);
        setUncertain("uncertain" in result);
      }
    } catch {
      setError(COMMENT_OUTCOME_UNKNOWN);
      setUncertain(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog post-comment"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form className="comment-form" onSubmit={(event) => void submit(event)}>
        <h2 id={titleId}>{location ? "Post an inline comment" : "Post a comment on the PR"}</h2>
        {location && (
          <p className="comment-location">
            <code>{location.file}</code>
            <br />
            Head revision <code>{location.headSha.slice(0, 12)}</code> ·{" "}
            {location.endLine && location.endLine > location.line
              ? `Lines ${location.line}–${location.endLine}`
              : `Line ${location.line}`}
          </p>
        )}
        {location && (
          <label className="confirm-comment-location">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy || uncertain}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            Confirm the target on the head (new) side of the diff
          </label>
        )}
        <p>This is posted to GitHub under your account. Edit it first if you like.</p>
        <textarea
          ref={textareaRef}
          value={body}
          readOnly={busy || uncertain}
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
          {uncertain && (
            <button type="button" className="btn" onClick={() => void window.reviewBuddy.openExternal(prUrl)}>
              Check on GitHub
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {uncertain ? "Close" : "Cancel"}
          </button>
          <button type="submit" className="btn primary" disabled={!canPost}>
            {busy ? "Posting…" : "Post comment"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
