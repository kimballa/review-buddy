// Right-pane view of one PR: header with summary, the agent conversation and activity feed, and a composer.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { isPolledSection } from "../../../shared/sections";
import { SECTION_TITLES } from "../../../shared/types";
import type { AgentActivity, ConversationMessage, TrackedPr } from "../../../shared/types";
import { ciIndicator } from "../../../shared/ciStatus";
import type { PrFileIndex } from "../../../shared/codeRefs";
import { composerKeyAction } from "../../../shared/composerKeys";
import type { ComposerKeyAction } from "../../../shared/composerKeys";
import { CiIndicator } from "./CiIndicator";
import { Markdown } from "./Markdown";
import { PostCommentDialog } from "./PostCommentDialog";
import { PromptText } from "./PromptText";
import { useSkillNames } from "../useSkillNames";
import { PrLink } from "./PrLink";
import { TagChips } from "./TagChips";
import { Tooltip } from "./Tooltip";

/** Length of the `msg-enter` animation in app.css, plus a frame of slack for keeping the view pinned. */
const ENTER_FOLLOW_MS: number = 240;

/** Composer hint for the platform's newline chord. */
const NEWLINE_HINT: string = navigator.userAgent.includes("Mac") ? "⌘↵" : "Ctrl+↵";

/** Props for the conversation pane. */
export interface ConversationPaneProps {
  /** Selected PR. */
  pr: TrackedPr;
  /** Its conversation, oldest first; undefined while it loads. */
  messages: ConversationMessage[] | undefined;
  /** Agent activity for the PR, if any. */
  activity: AgentActivity | undefined;
  /** Agent display name. */
  agentName: string;
  /** When true, new messages appear without animating in. */
  reducedMotion: boolean;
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
  queued,
  select,
  onPostQuestions,
  skills,
}: {
  message: ConversationMessage;
  agentName: string;
  fileIndex: PrFileIndex | null;
  queued: boolean;
  select: (name: string) => void;
  onPostQuestions: (markdown: string) => void;
  skills: ReadonlySet<string>;
}): ReactElement {
  const { launch } = message;
  const [expanded, setExpanded] = useState(false);
  if (message.role === "activity") {
    return (
      <>
        <div className="msg activity">
          <span className="prompt">›</span>
          <span className="time">{timeOf(message.createdAt)}</span>
          {launch ? (
            <span>
              Launching{" "}
              <a
                href="#conversation"
                onClick={(e) => {
                  e.preventDefault();
                  select(launch);
                }}
              >
                {launch}
              </a>
              ...
            </span>
          ) : (
            <Markdown source={message.body} fileIndex={fileIndex} />
          )}
          {message.template && (
            <Tooltip content={expanded ? "Hide prompt" : "Show prompt"}>
              <button
                className="prompt-toggle"
                aria-label="Toggle prompt"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                …
              </button>
            </Tooltip>
          )}
        </div>
        {expanded && (
          <pre className="prompt-panel">
            <PromptText text={message.template ?? ""} />
          </pre>
        )}
      </>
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
        {queued && <span className="msg-queued">Queued</span>}
      </div>
      <Markdown
        source={message.body}
        fileIndex={fileIndex}
        onPostQuestions={message.role === "agent" ? onPostQuestions : undefined}
        reviewerRequest={
          message.reviewerRequest && {
            status: message.reviewerRequest,
            onStart: () => window.reviewBuddy.startReviewers(message.prKey, message.id),
          }
        }
        skills={message.role === "user" ? skills : undefined}
      />
    </div>
  );
}

/**
 * Renders the selected PR's header, conversation, and message composer.
 *
 * @param props Selected PR, messages, and agent state.
 * @returns The content pane.
 */
export function ConversationPane({
  pr,
  messages: allMessages,
  activity,
  agentName,
  reducedMotion,
}: ConversationPaneProps): ReactElement {
  const [choice, setChoice] = useState({ key: pr.key, name: "" });
  /** Comment text being edited in the post-comment dialog for `pr`, or undefined when it is closed. */
  const [commentDraft, setCommentDraft] = useState<{ key: string; body: string } | undefined>(undefined);
  const reviewers = [
    ...new Set(allMessages?.flatMap((message) => (message.reviewer ? [message.reviewer] : []))),
  ];
  const reviewer = choice.key === pr.key && reviewers.includes(choice.name) ? choice.name : "";
  const messages = allMessages?.filter((message) => (message.reviewer ?? "") === reviewer);
  function select(name: string): void {
    setChoice({ key: pr.key, name });
  }
  const [draft, setDraft] = useState<string>("");
  // Refetched when the conversation grows so a skill added since the last message still links.
  const skills: ReadonlySet<string> = useSkillNames(allMessages?.length);
  // Changed files for code-reference links, tagged with the PR and head they describe.
  const [files, setFiles] = useState<{ key: string; index: PrFileIndex | null }>({ key: "", index: null });
  const filesKey: string = `${pr.key}@${pr.headSha}`;
  const fileIndex: PrFileIndex | null = files.key === filesKey ? files.index : null;
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const lastId: number = messages?.at(-1)?.id ?? 0;

  // Newest message already present when this PR's conversation loaded; only later ones animate in,
  // so the first render and switching PRs never animate. Set during render (not in an effect) so
  // the loaded messages never render once as "new".
  const [baseline, setBaseline] = useState<{ key: string; lastId: number } | undefined>(undefined);
  if (messages && baseline?.key !== pr.key) setBaseline({ key: pr.key, lastId });
  const appendedAfter: number = baseline?.key === pr.key && !reducedMotion ? baseline.lastId : Infinity;
  // Messages whose enter animation has finished; their slots drop the clipping it needs.
  const [settled, setSettled] = useState<ReadonlySet<number>>(new Set());
  const animatingAppend: boolean = lastId > appendedAfter;

  useLayoutEffect(() => {
    const thread: HTMLDivElement | null = threadRef.current;
    if (!thread) return;
    thread.scrollTop = thread.scrollHeight;
    if (!animatingAppend) return;
    // Keep the bottom pinned while the new message grows, so earlier ones slide up with it.
    const end: number = performance.now() + ENTER_FOLLOW_MS;
    let frame: number = 0;
    const follow = (): void => {
      thread.scrollTop = thread.scrollHeight;
      if (performance.now() < end) frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [lastId, pr.key, animatingAppend, activity?.running]);

  // Size the composer to its content; CSS caps it at 8 lines.
  useLayoutEffect(() => {
    const box: HTMLTextAreaElement | null = composerRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft, reviewer]);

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
  const canSync: boolean = isPolledSection(pr.section);
  const syncing: boolean = canSync && syncingKeys.has(pr.key);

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
    if (!text || reviewer) return;
    setDraft("");
    void window.reviewBuddy.sendMessage(pr.key, text);
  }

  const queuedCount: number = activity?.queuedMessageIds.length ?? 0;
  const status: string = activity?.running
    ? `${agentName} is working${queuedCount > 0 ? ` · ${queuedCount} message(s) queued` : ""}${activity.pendingFollowUp ? " · follow-up pending" : ""}`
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
            <Tooltip content="Conversations">
              <button className="btn" aria-label="Conversations" popoverTarget="conversations">
                …
              </button>
            </Tooltip>
            <div
              popover="auto"
              id="conversations"
              className="popup"
              onClick={(e) => e.currentTarget.hidePopover()}
            >
              {["", ...reviewers].map((name) => (
                <button key={name} aria-pressed={name === reviewer} onClick={() => select(name)}>
                  {name || "ReviewBuddy (main)"}
                </button>
              ))}
            </div>
            <Tooltip content={canSync ? "Poll GitHub now" : ""}>
              <button
                className={`btn sync${syncing ? " busy" : ""}`}
                onClick={sync}
                disabled={!canSync || syncing}
                aria-busy={syncing}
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
            </Tooltip>
            <button className="btn" onClick={() => void window.reviewBuddy.openExternal(pr.url)}>
              <span className="github-icon" aria-hidden="true" />
              GitHub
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
      {reviewer && (
        <div className="breadcrumb">
          <a
            href="#conversation"
            onClick={(e) => {
              e.preventDefault();
              select("");
            }}
          >
            &lt;&lt; Back to ReviewBuddy
          </a>{" "}
          / {reviewer}
        </div>
      )}
      <div id="conversation" className="thread" ref={threadRef} aria-live="polite">
        {messages?.length === 0 && <div className="msg activity">No activity yet.</div>}
        {messages?.map((message) => {
          const entering: boolean = message.id > appendedAfter && !settled.has(message.id);
          return (
            <div
              key={message.id}
              className={`msg-slot${entering ? " enter" : ""}`}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) {
                  setSettled((ids) => new Set(ids).add(message.id));
                }
              }}
            >
              <div className="msg-clip">
                <MessageView
                  message={message}
                  agentName={reviewer || agentName}
                  select={select}
                  fileIndex={fileIndex}
                  queued={activity?.queuedMessageIds.includes(message.id) ?? false}
                  onPostQuestions={(body: string) => setCommentDraft({ key: pr.key, body })}
                  skills={skills}
                />
              </div>
            </div>
          );
        })}
        {status && !reviewer && (
          <div className="status">
            <span className="thinking">{status}</span>
          </div>
        )}
      </div>
      <div className="composer">
        <textarea
          ref={composerRef}
          disabled={!!reviewer}
          value={reviewer ? "" : draft}
          placeholder={
            reviewer
              ? "Read-only conversation"
              : `Ask ${agentName} about this PR… (↵ to send, ${NEWLINE_HINT} for a new line)`
          }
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
        <button className="btn primary magenta" onClick={send} disabled={!!reviewer || !draft.trim()}>
          Send
        </button>
      </div>
      {commentDraft && (
        <PostCommentDialog
          prKey={commentDraft.key}
          initialBody={commentDraft.body}
          onClose={() => setCommentDraft(undefined)}
        />
      )}
    </section>
  );
}
