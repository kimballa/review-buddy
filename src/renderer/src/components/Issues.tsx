import { useState, useLayoutEffect, useMemo, useRef } from "react";
import type { FormEvent, ReactElement } from "react";
import type { Issue, ToolPermission } from "../../../shared/types";
import { resolveCodeRef, type PrFileIndex } from "../../../shared/codeRefs";
import { issuesMarkdown } from "../issueMarkdown";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";

function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  return ref;
}

export function PermissionDialog({ request }: { request: ToolPermission }): ReactElement {
  const ref = useModal();
  const decide = (allow: boolean) => void window.reviewBuddy.decideTool(request.id, allow);
  return (
    <dialog
      ref={ref}
      className="dialog permission"
      aria-label="Tool permission"
      onCancel={(e) => {
        e.preventDefault();
        decide(false);
      }}
    >
      <h2>Allow {request.tool}?</h2>
      <p>
        {request.agent} · {request.key}
      </p>
      <pre>{request.detail}</pre>
      <div className="buttons">
        <button className="btn" onClick={() => decide(false)}>
          Deny
        </button>
        <button className="btn primary" onClick={() => decide(true)}>
          Allow once
        </button>
      </div>
    </dialog>
  );
}

function NewIssue({ prKey, close }: { prKey: string; close: () => void }): ReactElement {
  const ref = useModal();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    setBusy(true);
    const result = await window.reviewBuddy.saveIssue(prKey, {
      body: text("body"),
      file: text("file"),
      line: text("line") ? Number(text("line")) : undefined,
      endLine: text("endLine") ? Number(text("endLine")) : undefined,
      priority: text("priority"),
      code: text("code"),
    });
    if (result.ok) close();
    else {
      setError(result.error);
      setBusy(false);
    }
  }
  return (
    <dialog ref={ref} className="dialog post-comment new-issue" aria-label="New issue" onCancel={close}>
      <form onSubmit={(e) => void submit(e)}>
        <h2>New issue</h2>
        <p>{prKey} · Saved locally</p>
        <textarea required name="body" aria-label="Issue text" placeholder="Describe the issue…" />
        <div className="issue-fields">
          <label>
            File
            <input name="file" placeholder="src/example.ts" />
          </label>
          <label>
            Line
            <input name="line" type="number" min="1" />
          </label>
          <label>
            End line
            <input name="endLine" type="number" min="1" />
          </label>
          <label>
            Priority
            <input name="priority" placeholder="P1" />
          </label>
          <label>
            Code
            <input name="code" placeholder="C-3" />
          </label>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            Create issue
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface Props {
  prKey: string;
  issues: Issue[];
  fileIndex: PrFileIndex | null;
  discuss: (issue: Issue) => void;
  post: (body: string) => void;
}
export function Issues({ prKey, issues, fileIndex, discuss, post }: Props): ReactElement {
  const [showResolved, setShowResolved] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const { visible, issueList } = useMemo(() => {
    const visible = issues
      .filter((issue) => showResolved || issue.status === "open")
      .map((issue) => {
        const { file, line, endLine, body } = issue;
        const location = (file ?? "") + (line ? ":" + line + (endLine ? "-" + endLine : "") : "");
        const comment = location ? "`" + location + "`\n\n" + body : body;
        return { issue, location, comment };
      });
    return { visible, issueList: issuesMarkdown(visible.map(({ comment }) => comment)) };
  }, [issues, showResolved]);
  return (
    <div className="issues">
      <div className="issue-actions">
        <button className="btn primary" onClick={() => setCreating(true)}>
          New issue
        </button>
        <CopyButton text={issueList} label="Copy all" disabled={!visible.length} />
        <label>
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />{" "}
          Show resolved
        </label>
      </div>
      {error && <div role="alert">{error}</div>}
      {!visible.length && <p>{issues.length ? "No open issues." : "No local issues yet."}</p>}
      {visible.map(({ issue, location, comment }) => {
        const { file, line, endLine, priority, source, body, id, code, status } = issue;
        const link =
          fileIndex &&
          file &&
          resolveCodeRef({ path: file, line, endLine, text: location, index: 0 }, fileIndex);
        const resolved = status === "resolved";
        const label = resolved ? "Unresolve" : "Resolve";
        return (
          <article key={id} className="issue-card" data-status={status}>
            <div className="issue-meta">
              {priority && <strong>{priority}</strong>}
              <span>{code || "#" + id}</span>
              <span>{source}</span>
              {link ? (
                <button
                  className="pr-link"
                  aria-label={link.label}
                  onClick={() => void window.reviewBuddy.openExternal(link.url)}
                >
                  {location}
                </button>
              ) : (
                location
              )}
              {resolved && <span className="chip">Resolved</span>}
            </div>
            <Markdown source={body} fileIndex={fileIndex} />
            <div className="issue-actions">
              <button
                className="btn"
                onClick={() =>
                  void window.reviewBuddy
                    .saveIssue(prKey, { status: resolved ? "open" : "resolved" }, id)
                    .then((result) => setError(result.ok ? "" : result.error))
                }
              >
                <span aria-hidden="true">{resolved ? "!" : "✓"}</span>
                {label}
              </button>
              <button className="btn" onClick={() => discuss(issue)}>
                <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M2 3h16v11H9l-5 4v-4H2Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
                </svg>
                Discuss
              </button>
              <button className="btn" onClick={() => post(comment)}>
                <span className="github-icon" aria-hidden="true" />
                Post comment
              </button>
              <CopyButton text={comment} />
            </div>
          </article>
        );
      })}
      {creating && <NewIssue prKey={prKey} close={() => setCreating(false)} />}
    </div>
  );
}
