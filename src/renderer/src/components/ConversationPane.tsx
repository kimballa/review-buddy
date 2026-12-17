// Right-pane view of one PR: header with summary, the agent conversation and activity feed, and a composer.

import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { SECTION_TITLES } from "../../../shared/types";
import type { AgentActivity, ConversationMessage, TrackedPr } from "../../../shared/types";
import { ciIndicator } from "../../../shared/ciStatus";
import type { PrFileIndex } from "../../../shared/codeRefs";
import { composerKeyAction } from "../../../shared/composerKeys";
import type { ComposerKeyAction } from "../../../shared/composerKeys";
import { CiIndicator } from "./CiIndicator";
import { Markdown } from "./Markdown";
import { PrLink } from "./PrLink";
import { TagChips } from "./TagChips";

/** Composer hint for the platform's newline chord. */
const NEWLINE_HINT: string = navigator.userAgent.includes("Mac") ? "⌘↵" : "Ctrl+↵";

/** Props for the conversation pane. */
export interface ConversationPaneProps {
  /** Selected PR. */
  pr: TrackedPr;
  /** Its conversation, oldest first. */
  messages: ConversationMessage[];
  /** Agent activity for the PR, if any. */
  activity: AgentActivity | undefined;
  /** Agent display name. */
  agentName: string;
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function MessageView({
  message,
  agentName,
  fileIndex,
}: {
  message: ConversationMessage;
  agentName: string;
  fileIndex: PrFileIndex | null;
}): ReactElement {
  if (message.role === "activity") {
    return (
      <div className="msg activity">
        <span className="prompt">›</span>
        <span className="time">{timeOf(message.createdAt)}</span>
        <Markdown source={message.body} fileIndex={fileIndex} />
      </div>
    );
  }
  if (message.role === "system") {
    return <div className="msg system">⚠ {message.body}</div>;
  }
  return (
    <div className={`msg ${message.role}`}>
      <div className="msg-head">
        <span className="who">{message.role === "agent" ? agentName : "You"}</span>
        <span>{timeOf(message.createdAt)}</span>
      </div>
      <Markdown source={message.body} fileIndex={fileIndex} />
    </div>
  );
}

/**
 * Renders the selected PR's header, conversation, and message composer.
 *
 * @param props Selected PR, messages, and agent state.
 * @returns The content pane.
 */
export function ConversationPane({ pr, messages, activity, agentName }: ConversationPaneProps): ReactElement {
  const [draft, setDraft] = useState<string>("");
  // Changed files for code-reference links, tagged with the PR and head they describe.
  const [files, setFiles] = useState<{ key: string; index: PrFileIndex | null }>({ key: "", index: null });
  const filesKey: string = `${pr.key}@${pr.headSha}`;
  const fileIndex: PrFileIndex | null = files.key === filesKey ? files.index : null;
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const thread: HTMLDivElement | null = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [messages.length, pr.key]);

  useEffect(() => {
    let live: boolean = true;
    void window.reviewBuddy.getPrFiles(pr.key).then((index: PrFileIndex | null) => {
      if (live) setFiles({ key: filesKey, index });
    });
    return () => {
      live = false;
    };
  }, [pr.key, filesKey]);

  // PRs with a Sync in flight; the IPC call resolves when the (possibly shared) poll settles.
  const [syncingKeys, setSyncingKeys] = useState<ReadonlySet<string>>(new Set());
  const syncing: boolean = syncingKeys.has(pr.key);

  function sync(): void {
    const key: string = pr.key;
    setSyncingKeys((keys) => new Set(keys).add(key));
    void window.reviewBuddy.refreshPr(key).finally(() =>
      setSyncingKeys((keys) => {
        const next: Set<string> = new Set(keys);
        next.delete(key);
        return next;
      }),
    );
  }

  function send(): void {
    const text: string = draft.trim();
    if (!text) return;
    setDraft("");
    void window.reviewBuddy.sendMessage(pr.key, text);
  }

  const status: string = activity?.running
    ? `${agentName} is working${activity.queuedMessages > 0 ? ` · ${activity.queuedMessages} message(s) queued` : ""}${activity.pendingFollowUp ? " · follow-up pending" : ""}`
    : "";

  return (
    <section className="content" aria-label={`Conversation for ${pr.key}`}>
      <header className="pr-header">
        <h1>{pr.title}</h1>
        <div className="meta">
          <PrLink url={pr.url} prKey={pr.key} text={pr.key} />
          <span>@{pr.author}</span>
          <span className="chip">{SECTION_TITLES[pr.section]}</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <CiIndicator status={pr.ciStatus} lastResult={pr.lastCiResult} detail={pr.ciDetail} />
            {ciIndicator(pr.ciStatus, pr.lastCiResult, pr.ciDetail).label}
          </span>
          {pr.threadsTotal > 0 && (
            <span>
              {pr.threadsUnresolved} of {pr.threadsTotal} threads unresolved
            </span>
          )}
          <TagChips pr={pr} />
          <span className="actions">
            <button
              className={`btn sync${syncing ? " busy" : ""}`}
              onClick={sync}
              disabled={syncing}
              aria-busy={syncing}
              title="Poll GitHub now"
            >
              <svg className="sync-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                <path
                  d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.2h-4.2M5.5 21v-4.2h4.2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Sync
            </button>
            <button className="btn" onClick={() => void window.reviewBuddy.openExternal(pr.url)}>
              GitHub ↗
            </button>
          </span>
        </div>
        {pr.summary && (
          <div className="summary">
            <div className="summary-label">Summary</div>
            <Markdown source={pr.summary} fileIndex={fileIndex} />
          </div>
        )}
      </header>
      <div className="thread" ref={threadRef} aria-live="polite">
        {messages.length === 0 && <div className="msg activity">No activity yet.</div>}
        {messages.map((message) => (
          <MessageView key={message.id} message={message} agentName={agentName} fileIndex={fileIndex} />
        ))}
      </div>
      <div className="composer">
        <textarea
          value={draft}
          placeholder={`Ask ${agentName} about this PR… (↵ to send, ${NEWLINE_HINT} for a new line)`}
          aria-label="Message the agent"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            const action: ComposerKeyAction = composerKeyAction({
              key: event.key,
              isComposing: event.nativeEvent.isComposing,
              keyCode: event.keyCode,
              metaKey: event.metaKey,
              ctrlKey: event.ctrlKey,
              shiftKey: event.shiftKey,
            });
            if (action === "none") return;
            event.preventDefault();
            if (action === "submit") {
              send();
              return;
            }
            // Cmd/Ctrl+Enter insert nothing natively, so add the newline at the caret ourselves.
            const textarea: HTMLTextAreaElement = event.currentTarget;
            textarea.setRangeText("\n", textarea.selectionStart, textarea.selectionEnd, "end");
            setDraft(textarea.value);
          }}
        />
        <button className="btn primary" onClick={send} disabled={!draft.trim()}>
          Send
        </button>
        <div className="status">{status && <span className="thinking">{status}</span>}</div>
      </div>
    </section>
  );
}
