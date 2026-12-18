// A PR's agent and user tag chips, with removable user tags and a "+ TAG" button to add one.

import { useState } from "react";
import { createPortal } from "react-dom";
import type { FormEvent, ReactElement, SyntheticEvent } from "react";
import type { TrackedPr } from "../../../shared/types";
import { MAX_USER_TAG_LENGTH, checkUserTag } from "../../../shared/userTags";
import type { UserTagCheck } from "../../../shared/userTags";
import { Tooltip } from "./Tooltip";

/** Props for the tag chips. */
export interface TagChipsProps {
  /** PR whose tags to show. */
  pr: TrackedPr;
}

// Chips sit inside the draggable, clickable queue row; keep their clicks and drags to themselves.
function isolate(event: SyntheticEvent): void {
  event.stopPropagation();
}

/** Dialog with one input that adds a tag to the PR. */
function AddTagDialog({ pr, onClose }: { pr: TrackedPr; onClose: () => void }): ReactElement {
  const [input, setInput] = useState<string>("");
  const [error, setError] = useState<string>("");

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const local: UserTagCheck = checkUserTag(input, pr.userTags, pr.triageTag);
    const result: UserTagCheck = local.ok ? await window.reviewBuddy.addUserTag(pr.key, input) : local;
    if (result.ok) onClose();
    else setError(result.error);
  }

  // Portaled out of the row (whose clip-path would clip it); React still bubbles events to the
  // row, so the overlay stops them.
  return createPortal(
    <div
      className="overlay"
      onClick={isolate}
      onDragStart={isolate}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <form
        className="dialog small"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-tag-title"
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") onClose();
        }}
      >
        <h2 id="add-tag-title">+ Tag {pr.key}</h2>
        <input
          autoFocus
          value={input}
          maxLength={MAX_USER_TAG_LENGTH}
          placeholder="e.g. needs-security-review"
          aria-label="New tag"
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
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!input.trim()}>
            Add
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/**
 * Renders the agent's triage tag, the user's tags (each removable), and a button to add a tag.
 *
 * @param props PR whose tags to show.
 * @returns The chips.
 */
export function TagChips({ pr }: TagChipsProps): ReactElement {
  const [adding, setAdding] = useState<boolean>(false);
  return (
    <>
      {pr.mine && (
        <Tooltip content="You authored this PR">
          <span className="chip mine">mine</span>
        </Tooltip>
      )}
      {pr.triageTag && (
        <Tooltip content="Agent tag">
          <span className="chip">{pr.triageTag}</span>
        </Tooltip>
      )}
      {pr.userTags.map((tag: string) => (
        <Tooltip key={tag} content="Your tag">
          <span className="chip user-tag">
            {tag}
            <button
              className="chip-remove"
              aria-label={`Remove tag ${tag}`}
              draggable={false}
              onClick={(event) => {
                isolate(event);
                void window.reviewBuddy.removeUserTag(pr.key, tag);
              }}
              onKeyDown={isolate}
            >
              ×
            </button>
          </span>
        </Tooltip>
      ))}
      <button
        className="chip add-tag"
        aria-label={`Add a tag to ${pr.key}`}
        draggable={false}
        onClick={(event) => {
          isolate(event);
          setAdding(true);
        }}
        onKeyDown={isolate}
      >
        + tag
      </button>
      {adding && <AddTagDialog pr={pr} onClose={() => setAdding(false)} />}
    </>
  );
}
