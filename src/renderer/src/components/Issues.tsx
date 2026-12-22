import { useState, useLayoutEffect, useMemo, useRef } from "react";
import type { FormEvent, ReactElement } from "react";
import { ISSUE_RESOLUTION_TITLES } from "../../../shared/types";
import type { CommentLocation, Issue, IssueFields } from "../../../shared/types";
import { findFile, resolveCodeRef, type PrFileIndex } from "../../../shared/codeRefs";
import { issuesMarkdown } from "../issueMarkdown";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { DiscussIcon } from "./icons/DiscussIcon";
import { GitHubIcon } from "./icons/GitHubIcon";

function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  return ref;
}

function IssueEditor({
  prKey,
  repo,
  headSha,
  issue,
  postOnPr,
  close,
}: {
  prKey: string;
  repo: string;
  headSha: string;
  issue?: Issue;
  postOnPr?: () => void;
  close: () => void;
}): ReactElement {
  const ref = useModal();
  const [revision] = useState(headSha);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title = issue ? "Re-anchor issue" : "New issue";
  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || (issue && !revision)) return;
    const form = new FormData(e.currentTarget);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    setBusy(true);
    const location = {
      file: text("file"),
      line: text("line") ? Number(text("line")) : undefined,
      endLine: text("endLine") ? Number(text("endLine")) : undefined,
    };
    try {
      let fields: Partial<IssueFields>;
      if (issue) {
        const index = await window.reviewBuddy.getPrFiles(prKey);
        if (!index || index.headSha !== revision) {
          setError("Sync the PR and reopen this editor to verify the current revision.");
          return;
        }
        const file = findFile(location.file, index.files);
        if (!file || file.removed) {
          setError("Enter the path of a file on the head side of this PR diff.");
          return;
        }
        fields = { ...location, file: file.path };
      } else {
        fields = { ...location, body: text("body"), priority: text("priority"), code: text("code") };
      }
      const result = await window.reviewBuddy.saveIssue(
        prKey,
        fields,
        issue?.id,
        revision,
        issue && {
          file: issue.file,
          line: issue.line,
          endLine: issue.endLine,
          locationHeadSha: issue.locationHeadSha,
        },
      );
      if (result.ok) close();
      else setError(result.error);
    } catch {
      setError("Could not save the issue. Refresh the issue list and check its location.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className={`dialog post-comment new-issue${issue ? " reanchor-issue" : ""}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <form onSubmit={(e) => void submit(e)}>
        <h2>{title}</h2>
        {issue ? (
          <>
            {issue.locationHeadSha !== revision && (
              <p>
                {issue.locationHeadSha ? (
                  <>
                    Saved revision <code>{issue.locationHeadSha.slice(0, 12)}</code>
                  </>
                ) : (
                  "The saved location has no recorded revision."
                )}
              </p>
            )}
            {revision ? (
              <>
                <p>
                  Review the head-side lines on revision <code>{revision.slice(0, 12)}</code> and enter the
                  correct location.
                </p>
                <button
                  className="pr-link"
                  type="button"
                  onClick={() =>
                    void window.reviewBuddy.openExternal(`https://github.com/${repo}/tree/${revision}`)
                  }
                >
                  Browse files at this revision on GitHub
                </button>
              </>
            ) : (
              <p>Sync the PR and reopen this editor to review the current revision.</p>
            )}
          </>
        ) : (
          <>
            <p>{prKey} · Saved locally</p>
            <textarea required name="body" aria-label="Issue text" placeholder="Describe the issue…" />
          </>
        )}
        <div className="issue-fields">
          <label>
            File
            <input name="file" defaultValue={issue?.file} required={!!issue} placeholder="src/example.ts" />
          </label>
          <label>
            Head line
            <input name="line" type="number" min="1" required={!!issue} defaultValue={issue?.line} />
          </label>
          <label>
            End line
            <input name="endLine" type="number" min="1" defaultValue={issue?.endLine} />
          </label>
          {!issue && (
            <>
              <label>
                Priority
                <input name="priority" placeholder="P1" />
              </label>
              <label>
                Code
                <input name="code" placeholder="C-3" />
              </label>
            </>
          )}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          {postOnPr && (
            <button className="btn" type="button" disabled={busy} onClick={postOnPr}>
              Open PR comment draft
            </button>
          )}
          <button className="btn" type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || (!!issue && !revision)}>
            {issue ? "Confirm location" : "Create issue"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface Props {
  prKey: string;
  repo: string;
  headSha: string;
  issues: Issue[];
  /** Issue to scroll to when the list opens. */
  targetId?: number;
  fileIndex: PrFileIndex | null;
  discuss: (issue: Issue) => void;
  post: (body: string, location?: CommentLocation) => void;
}
export function Issues({
  prKey,
  repo,
  headSha,
  issues,
  targetId,
  fileIndex,
  discuss,
  post,
}: Props): ReactElement {
  const [showResolved, setShowResolved] = useState(() =>
    issues.some(({ id, status }) => id === targetId && status === "resolved"),
  );
  const targetRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    targetRef.current?.scrollIntoView({ block: "start" });
    targetRef.current?.focus({ preventScroll: true });
  }, []);
  const [creating, setCreating] = useState(false);
  const [reanchoring, setReanchoring] = useState<{ issue: Issue; comment: string }>();
  const [preparing, setPreparing] = useState(false);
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

  async function postIssue(issue: Issue, comment: string): Promise<void> {
    const { file, line, endLine, locationHeadSha } = issue;
    setError("");
    if (!file || !line) {
      post(comment);
      return;
    }
    if (!headSha || locationHeadSha !== headSha) {
      setReanchoring({ issue, comment });
      return;
    }
    setPreparing(true);
    try {
      const index = fileIndex ?? (await window.reviewBuddy.getPrFiles(prKey));
      if (!index || index.headSha !== locationHeadSha) {
        setError("Could not verify the file on this revision. Sync the PR and try again.");
        return;
      }
      const target = findFile(file, index.files);
      if (!target || target.removed) {
        setReanchoring({ issue, comment });
        return;
      }
      post(issue.body, { issueId: issue.id, file: target.path, line, endLine, headSha: locationHeadSha });
    } catch {
      setError("Could not load the PR diff. Sync the PR and try again.");
    } finally {
      setPreparing(false);
    }
  }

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
        const stale = !!line && (!issue.locationHeadSha || issue.locationHeadSha !== headSha);
        const link =
          !stale &&
          fileIndex &&
          file &&
          resolveCodeRef({ path: file, line, endLine, text: location, index: 0 }, fileIndex);
        const resolved = status === "resolved";
        const label = resolved ? "Unresolve" : "Resolve";
        return (
          <article
            key={id}
            ref={id === targetId ? targetRef : undefined}
            tabIndex={id === targetId ? -1 : undefined}
            className="issue-card"
            data-status={status}
          >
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
              {resolved && (
                <span className="chip">
                  {issue.resolution ? ISSUE_RESOLUTION_TITLES[issue.resolution] : "Resolved"}
                </span>
              )}
              {stale && <span>Location needs review</span>}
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
                <DiscussIcon />
                Discuss
              </button>
              <button className="btn" disabled={preparing} onClick={() => void postIssue(issue, comment)}>
                <GitHubIcon />
                Post comment
              </button>
              {file && line && headSha && (
                <button
                  className="btn"
                  disabled={preparing}
                  onClick={() => setReanchoring({ issue, comment })}
                >
                  Re-anchor
                </button>
              )}
              <CopyButton text={comment} />
            </div>
          </article>
        );
      })}
      {creating && (
        <IssueEditor prKey={prKey} repo={repo} headSha={headSha} close={() => setCreating(false)} />
      )}
      {reanchoring && (
        <IssueEditor
          prKey={prKey}
          repo={repo}
          headSha={headSha}
          issue={reanchoring.issue}
          postOnPr={() => {
            setReanchoring(undefined);
            post(reanchoring.comment);
          }}
          close={() => setReanchoring(undefined)}
        />
      )}
    </div>
  );
}
