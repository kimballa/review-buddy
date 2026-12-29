// Right-pane view of one PR: header with summary, the agent conversation and activity feed, and a composer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TipCard } from "./TipCard";
import { WarningIcon } from "./icons/WarningIcon";
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactElement, ReactNode, RefObject } from "react";
import ReactMarkdown from "react-markdown";
import { displayReclassification } from "../../../shared/directives";
import { isPolledSection } from "../../../shared/sections";
import { reviewerCardStatus } from "../../../shared/reviewerCard";
import {
  CONVERSATION_RESET,
  CHECKOUT_NOT_USED,
  REPO_NOT_CONFIGURED,
  ISSUE_RESOLUTION_TITLES,
  SECTION_TITLES,
  reviewerConversationId,
} from "../../../shared/types";
import type {
  AgentActivity,
  CommentLocation,
  ConversationMessage,
  IssueEvent,
  MessageDetails,
  ToolPermission,
  PermissionTimeoutNotice,
  ReviewerRequestStatus,
  Chat,
  TrackedPr,
} from "../../../shared/types";
import { ciIndicator } from "../../../shared/ciStatus";
import { findFile, locateFile, repositoryPath, resolveCodeRef } from "../../../shared/codeRefs";
import type { PrFileIndex } from "../../../shared/codeRefs";
import { closeViewer, hideViewer, keepViewer, openViewer, viewerTitle } from "../../../shared/viewers";
import type { ViewerTabs, ViewerTarget } from "../../../shared/viewers";
import { ReviewedContext, ViewerContext } from "../viewerContext";
import { DiffFilesViewer } from "./DiffFilesViewer";
import { DiffViewer } from "./DiffViewer";
import { FileViewer } from "./FileViewer";
import { parseIssueDiscussion, type DiscussedIssue } from "../../../shared/issueDiscussion";
import { composerKeyAction } from "../../../shared/composerKeys";
import type { ComposerKeyAction } from "../../../shared/composerKeys";
import { PermissionCard } from "./PermissionCard";
import { Issues } from "./Issues";
import type { Issue } from "../../../shared/types";
import { CiIndicator } from "./CiIndicator";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { PromptText } from "./PromptText";
import { useSkillPicker } from "../useSkillPicker";
import { useSkillNames } from "../useSkillNames";
import { useAcknowledgeWhenVisible } from "../useAcknowledgeWhenVisible";
import { PrLink } from "./PrLink";
import { TagChips } from "./TagChips";
import { Tooltip } from "./Tooltip";
import { ArchiveIcon } from "./icons/ArchiveIcon";
import { ConversationsIcon } from "./icons/ConversationsIcon";
import { DiffIcon } from "./icons/DiffIcon";
import { GitHubIcon } from "./icons/GitHubIcon";
import { ResetIcon } from "./icons/ResetIcon";
import { SyncIcon } from "./icons/SyncIcon";

/** Length of the `msg-enter` animation in app.css, plus a frame of slack for keeping the view pinned. */
const ENTER_FOLLOW_MS: number = 220;
const VIEW_RETRY_MS = 1000;
const MIN_VISIBLE_REPLY_HEIGHT = 16;

/** Composer hint for the platform's newline chord. */
const NEWLINE_HINT: string = navigator.userAgent.includes("Mac") ? "⌘↵" : "Ctrl+↵";

export type ApprovalChat = Pick<PermissionTimeoutNotice, "id" | "conversationId" | "requestId"> & {
  timedOut?: true;
};

/** Props for the conversation pane. */
export interface ConversationPaneProps {
  /** Selected PR. */
  pr: TrackedPr | Chat;
  issues: Issue[];
  attachment?: Issue;
  attach: (issue?: Issue) => void;
  onClose: () => void;
  onSetChatDone: (done: boolean) => void;
  /** Diff and file tabs of this PR. */
  viewers: ViewerTabs;
  updateViewers: (key: string, update: (tabs: ViewerTabs) => ViewerTabs) => void;
  /** Its conversation, oldest first; undefined while it loads. */
  messages: ConversationMessage[] | undefined;
  /** Agent activity for the PR, if any. */
  activity: AgentActivity | undefined;
  permissions: ToolPermission[];
  permissionTimeouts: PermissionTimeoutNotice[];
  approvalChat?: ApprovalChat;
  revealedApprovalRef: RefObject<ApprovalChat | undefined>;
  reviewUpdate?: { messageId: number };
  onPresentReviewUpdate: (key: string, messageId: number, presenting: boolean) => void;
  onViewReviewUpdate: (key: string, messageId: number) => Promise<boolean>;
  /** Agent display name. */
  agentName: string;
  /** Lowercased repositories that have a local checkout configured. */
  checkoutRepos: string[];
  /** Opens the config at where the repository is added. */
  onAddRepo: (repo: string) => void;
  /** When true, new messages appear without animating in. */
  reducedMotion: boolean;
  /** Current PR's unsent chat message. */
  draft: string;
  setDraft: (draft: string) => void;
  onSend: () => void;
  onPostComment: (body: string, location?: CommentLocation) => void;
}

function ApprovalDot({ label = "Approval needed" }: { label?: string }): ReactElement {
  return <i className="approval-dot" role="img" aria-label={label} />;
}

function PermissionTimeoutMessage({ message }: { message: ConversationMessage }): ReactElement {
  const text = useRef<HTMLSpanElement>(null);
  useAcknowledgeWhenVisible(text, message.id, window.reviewBuddy.viewPermissionTimeout);
  return (
    <div className="msg system">
      <span ref={text}>⚠ {message.body}</span>
    </div>
  );
}

/** Handles `onAuxClick`, which other buttons trigger too. */
function onMiddleClick(run: () => void): (event: MouseEvent) => void {
  return (event) => {
    if (event.button === 1) run();
  };
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function StatusText({
  text,
  children,
  animate,
  working = false,
}: {
  text: string;
  children: ReactNode;
  animate: boolean;
  working?: boolean;
}): ReactElement {
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!animate) return;
    const wrapper = line.current;
    const content = wrapper?.firstElementChild;
    if (!wrapper || !content) return;
    const measure = (): void => {
      const lineHeight = parseFloat(getComputedStyle(content).lineHeight);
      wrapper.toggleAttribute("data-single-line", content.getBoundingClientRect().height <= lineHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [animate]);
  return (
    <div
      ref={line}
      className={working ? "thinking typed-line" : "activity-text typed-line"}
      style={{ "--status-characters": Math.max(1, [...text].length) } as CSSProperties}
    >
      <div className="typed-text">{children}</div>
    </div>
  );
}

function MessageView({
  message,
  issue,
  agentName,
  fileIndex,
  queued,
  beforeReset,
  reviewerStatus,
  select,
  onOpenIssue,
  onPostQuestions,
  skills,
  reducedMotion,
  followDetails,
  entering,
}: {
  message: ConversationMessage;
  /** Issue that an issue event reports on. */
  issue?: Issue;
  agentName: string;
  fileIndex: PrFileIndex | null;
  queued: boolean;
  /** Whether the conversation has been reset since this message. */
  beforeReset: boolean;
  /** Status to show on this message's reviewer card. */
  reviewerStatus?: ReviewerRequestStatus;
  select: (id: string) => void;
  onOpenIssue: (id: number) => void;
  onPostQuestions?: (markdown: string) => void;
  skills: ReadonlySet<string>;
  reducedMotion: boolean;
  followDetails: () => void;
  entering: boolean;
}): ReactElement {
  const { launch, hasPrompt, toolCall, prKey, id } = message;
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState<MessageDetails | null>();
  const [hadOutputOnMount] = useState(toolCall === "complete");
  useEffect(() => {
    if (!expanded) return;
    let current = true;
    const receive = (value: MessageDetails | null): void => {
      if (current) setDetails(value);
    };
    void window.reviewBuddy.getMessageDetails(prKey, id).then(receive, () => receive(null));
    return () => {
      current = false;
    };
  }, [expanded, prKey, id, toolCall]);
  useLayoutEffect(() => {
    if (expanded && details) followDetails();
  }, [expanded, details, followDetails]);
  if (message.issueEvent && issue)
    return <IssueEventCard issue={issue} event={message.issueEvent} onOpen={() => onOpenIssue(issue.id)} />;
  if (message.role === "activity" && message.body === CONVERSATION_RESET)
    return (
      <div className="msg reset-divider">
        <span>{message.body}</span>
      </div>
    );
  if (message.role === "activity" || message.role === "tool") {
    const detailsLabel = toolCall ? "tool details" : "prompt";
    const detailsId = `activity-details-${message.id}`;
    return (
      <>
        <div className="msg activity">
          <span className="prompt">›</span>
          <span className="time">{timeOf(message.createdAt)}</span>
          <StatusText text={message.body} animate={entering}>
            {message.role === "tool" ? (
              message.body
            ) : launch ? (
              <>
                Launching{" "}
                <a
                  href="#conversation"
                  onClick={(e) => {
                    e.preventDefault();
                    select(reviewerConversationId(launch, message.nativeThreadId));
                  }}
                >
                  {launch}
                </a>
                ...
              </>
            ) : (
              <Markdown source={displayReclassification(message.body)} fileIndex={fileIndex} />
            )}
          </StatusText>
          {(toolCall || hasPrompt) && (
            <Tooltip content={`${expanded ? "Hide" : "Show"} ${detailsLabel}`}>
              <button
                className="prompt-toggle"
                type="button"
                aria-label={`Toggle ${detailsLabel}`}
                aria-expanded={expanded}
                aria-controls={detailsId}
                onClick={() => {
                  if (expanded && reducedMotion) setDetails(undefined);
                  setExpanded(!expanded);
                }}
              >
                …
              </button>
            </Tooltip>
          )}
        </div>
        {(toolCall || hasPrompt) && (
          <div
            className="activity-details"
            id={detailsId}
            data-expanded={expanded}
            inert={!expanded}
            aria-live={toolCall ? "off" : undefined}
            onTransitionEnd={(event) => {
              if (
                !expanded &&
                event.target === event.currentTarget &&
                event.propertyName === "grid-template-rows"
              )
                setDetails(undefined);
            }}
          >
            <div className="activity-details-clip">
              {details?.toolCall ? (
                <pre className="prompt-panel tool-panel">
                  <strong>Input</strong>
                  {"\n"}
                  {details.toolCall.input}
                  {"\n\n"}
                  <strong>Output</strong>
                  {"\n"}
                  {(details.toolCall.output ??
                    (toolCall === "pending"
                      ? "No output recorded yet."
                      : toolCall === "complete"
                        ? "Loading output…"
                        : "Output unavailable.")) ||
                    "No output returned."}
                </pre>
              ) : details?.prompt ? (
                <pre className="prompt-panel">
                  <PromptText text={details.prompt} />
                </pre>
              ) : expanded ? (
                <pre className="prompt-panel">{details === null ? "Details unavailable." : "Loading…"}</pre>
              ) : null}
            </div>
          </div>
        )}
        {toolCall && (
          <span className="tool-announcement" role="status">
            {!hadOutputOnMount && toolCall === "complete" ? "Tool call finished." : null}
          </span>
        )}
      </>
    );
  }
  if (message.role === "system") {
    return <div className="msg system">⚠ {message.body}</div>;
  }
  const discussion = message.role === "user" ? parseIssueDiscussion(message.body) : null;
  const markdown = discussion
    ? `${discussion.feedback}\n\n**Issue ${discussion.issue.code || "#" + discussion.issue.id}**\n\n${discussion.issue.body}`
    : message.body;
  return (
    <div className={`msg ${message.role}`}>
      <div className="msg-head">
        <span className="who">
          {message.role === "agent" ? agentName : message.role === "implementer" ? "Coding agent" : "You"}
        </span>
        <span>{timeOf(message.createdAt)}</span>
        {queued && <span className="msg-queued">Queued</span>}
        <div className="msg-copy">
          <Tooltip content="Copy to clipboard">
            <CopyButton text={markdown} iconOnly aria-label="Copy to clipboard" />
          </Tooltip>
        </div>
      </div>
      <ReviewedContext value={message.reviewed}>
        <Markdown
          source={discussion?.feedback ?? message.body}
          renderDirectives={message.role !== "implementer"}
          fileIndex={fileIndex}
          onPostQuestions={message.role === "agent" ? onPostQuestions : undefined}
          reviewerRequest={
            reviewerStatus && {
              status: reviewerStatus,
              closed: beforeReset,
              onStart: () => window.reviewBuddy.startReviewers(message.prKey, message.id),
            }
          }
          skills={message.role === "user" ? skills : undefined}
        />
      </ReviewedContext>
      {discussion && <DiscussedIssueCard issue={discussion.issue} fileIndex={fileIndex} />}
    </div>
  );
}

/** A conversation card for something about the review's setup that the user can fix. */
function WarningCard({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className="msg card warning">
      <div className="card-title">
        <WarningIcon />
        {title}
      </div>
      <div>{children}</div>
    </div>
  );
}

/** Asks the user to list an unknown repository in the config, with a checkout for reviews to read. */
function RepoSetupCard({ repo, onAdd }: { repo: string; onAdd: (repo: string) => void }): ReactElement {
  return (
    <WarningCard title="Repository not configured">
      Agentic reviewers are more capable with full source. Reviews of {repo} can’t read a local checkout.{" "}
      <button type="button" className="link-button" onClick={() => onAdd(repo)}>
        Add {repo} to your config
      </button>
    </WarningCard>
  );
}

/** Offers to restart a review whose checkout was configured after the agent began. */
function CheckoutNotUsedCard({ onRestart }: { onRestart: () => void }): ReactElement {
  return (
    <WarningCard title="Checkout was not used this turn">
      A local checkout was configured for this repo while the agent was active.{" "}
      <button type="button" className="link-button" onClick={onRestart}>
        Restart the conversation
      </button>{" "}
      to have the agent use it.
    </WarningCard>
  );
}

/** One-line link to an issue the agent created or resolved. */
function IssueEventCard({
  issue,
  event,
  onOpen,
}: {
  issue: Issue;
  event: IssueEvent;
  onOpen: () => void;
}): ReactElement {
  const { id, code, priority, body } = issue;
  return (
    <button type="button" className="msg issue-event" data-event={event} onClick={onOpen}>
      <span>
        {event === "created"
          ? "New issue"
          : event === "resolved"
            ? "Resolved"
            : `Resolved · ${ISSUE_RESOLUTION_TITLES[event]}`}
      </span>
      {priority && <strong>{priority}</strong>}
      <span>{code || "#" + id}</span>
      <span className="issue-event-title">{body.trim().split("\n", 1)[0].replaceAll("`", "")}</span>
    </button>
  );
}

function DiscussedIssueCard({
  issue,
  fileIndex,
}: {
  issue: DiscussedIssue;
  fileIndex: PrFileIndex | null;
}): ReactElement {
  const { id, code, file, line, endLine, body } = issue;
  const location = (file ?? "") + (line ? ":" + line + (endLine ? "-" + endLine : "") : "");
  const link =
    file && fileIndex && resolveCodeRef({ path: file, line, endLine, text: location, index: 0 }, fileIndex);
  return (
    <details className="issue-card issue-discussion">
      <summary>
        <strong>Issue {code || "#" + id}</strong>
        {file && (
          <span className="issue-location">
            {link ? (
              <a
                className="pr-link"
                href={link.url}
                aria-label={link.label}
                onClick={(event) => {
                  event.preventDefault();
                  void window.reviewBuddy.openExternal(link.url);
                }}
              >
                {location}
              </a>
            ) : (
              location
            )}
          </span>
        )}
      </summary>
      <Markdown source={body} fileIndex={fileIndex} renderDirectives={false} />
    </details>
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
  issues,
  attachment,
  attach,
  onClose,
  onSetChatDone,
  viewers,
  updateViewers,
  messages: allMessages,
  activity,
  permissions,
  permissionTimeouts,
  approvalChat,
  revealedApprovalRef,
  reviewUpdate,
  onPresentReviewUpdate,
  onViewReviewUpdate,
  agentName,
  checkoutRepos,
  onAddRepo,
  reducedMotion,
  draft,
  setDraft,
  onSend,
  onPostComment,
}: ConversationPaneProps): ReactElement {
  const attached = !("detached" in pr);
  const requestedChat = approvalChat?.conversationId ?? "";
  const [choice, setChoice] = useState(requestedChat);
  const [targetIssue, setTargetIssue] = useState<number>();
  const [tabs, setTabs] = useState<string[]>(requestedChat ? [requestedChat] : []);
  const [lastApprovalChat, setLastApprovalChat] = useState(approvalChat);
  if (lastApprovalChat !== approvalChat) {
    setLastApprovalChat(approvalChat);
    if (approvalChat) {
      setChoice(requestedChat);
      if (requestedChat && !tabs.includes(requestedChat)) setTabs([...tabs, requestedChat]);
    }
  }
  const [lastReviewUpdate, setLastReviewUpdate] = useState(reviewUpdate);
  if (lastReviewUpdate !== reviewUpdate) {
    setLastReviewUpdate(reviewUpdate);
    if (reviewUpdate) setChoice("");
  }
  const requestedUpdateId = reviewUpdate?.messageId;
  const unreadUpdateId = "reviewUpdateMessageId" in pr ? pr.reviewUpdateMessageId : undefined;
  const showIssues = choice === "issues";
  const viewing = viewers.active !== undefined;
  const showThread = !showIssues && !viewing;
  const open = issues.filter((i) => i.status === "open").length;
  const reviewers = new Map<string, string>();
  const nativeStatuses = new Map<string, string>();
  for (const { reviewer, nativeThreadId, role, body } of allMessages ?? []) {
    if (!reviewer) continue;
    const id = reviewerConversationId(reviewer, nativeThreadId);
    reviewers.set(id, reviewer);
    if (nativeThreadId && role === "activity") nativeStatuses.set(id, body);
  }
  const resetId = allMessages?.findLast(({ body }) => body === CONVERSATION_RESET)?.id ?? 0;
  const needsApproval = new Set(permissions.map(({ conversationId }) => conversationId));
  const timedOutIds = new Set(permissionTimeouts.map(({ id }) => id));
  const timedOutChats = new Set(permissionTimeouts.map(({ conversationId }) => conversationId));
  const visibleTabs = [...new Set([...tabs, ...needsApproval, ...timedOutChats])].filter((id) =>
    reviewers.has(id),
  );
  const hiddenConversationCount = reviewers.size - visibleTabs.length;
  const conversationsLabel =
    hiddenConversationCount > 0 ? `Conversations (${hiddenConversationCount} without tabs)` : "Conversations";
  const reviewerId = reviewers.has(choice) ? choice : "";
  const chatPermissions = permissions.filter(({ conversationId }) => conversationId === reviewerId);
  const revealApproval =
    showThread && !approvalChat?.timedOut && chatPermissions.some(({ id }) => id === approvalChat?.id);
  const timeoutRef = useRef<HTMLDivElement>(null);
  const approvalRef = useRef<HTMLElement>(null);
  const reviewUpdateRef = useRef<HTMLDivElement>(null);
  const reviewer = reviewers.get(reviewerId) ?? "";
  const messages = allMessages?.filter(
    (message) =>
      (message.reviewer ? reviewerConversationId(message.reviewer, message.nativeThreadId) : "") ===
      reviewerId,
  );
  const [focusedPermission, setFocusedPermission] = useState<number>();
  useEffect(() => {
    const permissionId = (event: Event): string | undefined =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-permission-id]")?.dataset.permissionId
        : undefined;
    const trackFocus = (event: FocusEvent): void => {
      const id = permissionId(event);
      setFocusedPermission(id === undefined ? undefined : Number(id));
    };
    const clearOnOutsideClick = (event: PointerEvent): void => {
      if (permissionId(event) === undefined) setFocusedPermission(undefined);
    };
    document.addEventListener("focusin", trackFocus);
    document.addEventListener("pointerdown", clearOnOutsideClick, true);
    return () => {
      document.removeEventListener("focusin", trackFocus);
      document.removeEventListener("pointerdown", clearOnOutsideClick, true);
    };
  }, []);
  const focusedTimeout =
    focusedPermission === undefined
      ? undefined
      : permissionTimeouts.find(({ requestId }) => requestId === focusedPermission);
  const requestedTimeoutId = approvalChat?.timedOut
    ? permissionTimeouts.find(
        ({ id, requestId }) =>
          id === approvalChat.id || (requestId !== undefined && requestId === approvalChat.requestId),
      )?.id
    : undefined;
  const timeoutTargetId = requestedTimeoutId ?? focusedTimeout?.id;
  const revealTimeout = showThread && messages?.some(({ id }) => id === timeoutTargetId);
  const revealReviewUpdate =
    showThread && !reviewerId && messages?.some(({ id }) => id === requestedUpdateId);
  const repo = attached ? pr.repo.toLowerCase() : "";
  const entries: Array<{ message: ConversationMessage; reasoning?: string[] }> = [];
  for (const message of messages ?? []) {
    const suggestsRepo = message.role === "activity" && message.body === REPO_NOT_CONFIGURED;
    // The suggestion goes away once the repository has a checkout.
    if (suggestsRepo && checkoutRepos.includes(repo)) continue;
    // A reset since then has already restarted the conversation.
    if (message.role === "activity" && message.body === CHECKOUT_NOT_USED && message.id < resetId) continue;
    if (message.role === "reasoning") {
      const previous = entries.at(-1)?.reasoning;
      if (previous) previous.push(message.body);
      else entries.push({ message, reasoning: [message.body] });
    } else {
      entries.push({ message });
    }
  }
  const running = reviewerId ? activity?.runningReviewers?.includes(reviewerId) : activity?.running;
  const stoppableTurn = activity?.stoppableTurns?.[reviewerId];
  const paused = !reviewerId && activity?.paused;
  function select(id: string): void {
    if (reviewers.has(id)) setTabs((current) => (current.includes(id) ? current : [...current, id]));
    updateViewers(pr.key, hideViewer);
    setChoice(id);
    setTargetIssue(undefined);
  }
  // Refetched when the conversation grows so a skill added since the last message still links.
  const skills: ReadonlySet<string> = useSkillNames(allMessages?.length);
  // Changed files for code-reference links, tagged with the PR and head they describe.
  const [files, setFiles] = useState<{ key: string; index: PrFileIndex | null }>({ key: "", index: null });
  const filesKey: string = `${pr.key}@${attached ? pr.headSha : ""}`;
  const fileIndex: PrFileIndex | null = files.key === filesKey ? files.index : null;
  const threadRef = useRef<HTMLDivElement>(null);
  const followThread = useRef(true);
  const viewedThread = useRef("");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const picker = useSkillPicker(composerRef, skills, setDraft);
  const lastId = messages?.findLast(({ id }) => id > 0)?.id ?? 0;
  const followDetails = useCallback((): void => {
    const thread = threadRef.current;
    if (thread && followThread.current) thread.scrollTop = thread.scrollHeight;
  }, []);

  const headSha = attached ? pr.headSha : "";
  const baseSha = attached ? pr.baseSha : "";
  const viewerActions = useMemo(
    () => ({
      prKey: pr.key,
      headSha,
      baseSha,
      open: (target: ViewerTarget, preview?: boolean): void => {
        const { kind, path } = target;
        // An agent can write one path in several ways. They share a tab.
        const found =
          path &&
          fileIndex &&
          (kind === "diff"
            ? findFile(repositoryPath(path, fileIndex), fileIndex.files)?.path
            : locateFile(path, fileIndex));
        updateViewers(pr.key, (tabs) => openViewer(tabs, { ...target, path: found || path }, preview));
      },
      onGrow: followDetails,
    }),
    [pr.key, headSha, baseSha, fileIndex, updateViewers, followDetails],
  );
  const viewerTabRef = useRef<HTMLButtonElement>(null);
  const viewerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    viewerTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // The link that opened this tab may now be hidden, which would drop keyboard focus.
    if (document.activeElement?.checkVisibility() === false)
      viewerRef.current?.querySelector<HTMLElement>(".viewer-body")?.focus({ preventScroll: true });
  }, [viewers.active]);

  // Newest message already present when this PR's conversation loaded; only later ones animate in,
  // so the first render and switching PRs never animate. Set during render (not in an effect) so
  // the loaded messages never render once as "new".
  const [baseline, setBaseline] = useState<{ key: string; initialLastId: number; lastId: number }>();
  // Give the jump its final layout even if some of these messages just arrived.
  if (
    allMessages &&
    (baseline?.key !== pr.key || ((revealReviewUpdate || revealTimeout) && baseline.lastId < lastId))
  ) {
    // Pending timeout notices use negative IDs until they can be saved.
    const newestId = allMessages.findLast(({ id }) => id > 0)?.id ?? 0;
    setBaseline({
      key: pr.key,
      initialLastId: baseline?.key === pr.key ? baseline.initialLastId : newestId,
      lastId: newestId,
    });
  }
  const appendedAfter: number = baseline?.key === pr.key && !reducedMotion ? baseline.lastId : Infinity;
  // Messages whose enter animation has finished; their slots drop the clipping it needs.
  const [settled, setSettled] = useState<ReadonlySet<number>>(new Set());
  const animatingAppend: boolean = lastId > appendedAfter;
  // Messages loaded when opening the PR still use the card's jump to the unread reply.
  const liveUpdateId =
    showThread &&
    !reviewerId &&
    baseline &&
    unreadUpdateId !== undefined &&
    unreadUpdateId > baseline.initialLastId
      ? unreadUpdateId
      : undefined;
  const reviewUpdateMessageId = requestedUpdateId ?? liveUpdateId;
  const hasReviewUpdateReply = messages?.some(({ id }) => id === reviewUpdateMessageId);

  useLayoutEffect(() => {
    if (!revealApproval || !approvalRef.current || revealedApprovalRef.current === approvalChat) return;
    approvalRef.current.scrollIntoView({ block: "start" });
    approvalRef.current.focus({ preventScroll: true });
    revealedApprovalRef.current = approvalChat;
  }, [approvalChat, revealApproval, revealedApprovalRef]);

  useLayoutEffect(() => {
    const thread: HTMLDivElement | null = threadRef.current;
    if (!thread) return;
    const view = `${pr.key}:${reviewerId}`;
    if (viewedThread.current !== view) {
      viewedThread.current = view;
      followThread.current = true;
    }
    if (!followThread.current) return;
    thread.scrollTop = thread.scrollHeight;
    if (!animatingAppend) return;
    // Keep the bottom pinned while the new message grows, so earlier ones slide up with it.
    const end: number = performance.now() + ENTER_FOLLOW_MS;
    let frame: number = 0;
    const follow = (): void => {
      if (!followThread.current) return;
      thread.scrollTop = thread.scrollHeight;
      if (performance.now() < end) frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [lastId, pr.key, reviewerId, animatingAppend, running, showThread]);

  useLayoutEffect(() => {
    const notice = timeoutRef.current;
    const thread = threadRef.current;
    if (!revealTimeout || !notice || !thread) return;
    if (requestedTimeoutId !== undefined) {
      if (revealedApprovalRef.current === approvalChat) return;
      revealedApprovalRef.current = approvalChat;
    } else if (document.activeElement !== document.body) {
      return;
    }
    followThread.current = false;
    thread.scrollTop += notice.getBoundingClientRect().top - thread.getBoundingClientRect().top;
    notice.focus({ preventScroll: true });
  }, [approvalChat, requestedTimeoutId, revealTimeout, revealedApprovalRef, timeoutTargetId]);

  useLayoutEffect(() => {
    const thread = threadRef.current;
    const reply = hasReviewUpdateReply ? reviewUpdateRef.current : null;
    if (reviewUpdateMessageId === undefined || !thread) return;
    if (requestedUpdateId !== undefined && (!revealReviewUpdate || !reply)) return;
    const doc = thread.ownerDocument;
    const clip = revealReviewUpdate ? null : reply?.querySelector(".msg-clip");
    const body = clip?.querySelector(".msg.agent .md");
    let active = true;
    let acknowledging = false;
    let revealed = false;
    let presenting = false;
    let retry: number | undefined;
    const present = (visible: boolean): void => {
      if (visible === presenting) return;
      presenting = visible;
      onPresentReviewUpdate(pr.key, reviewUpdateMessageId, visible);
    };
    const view = (): void => {
      if (!active || acknowledging) return;
      if (doc.visibilityState !== "visible" || !doc.hasFocus()) {
        present(false);
        return;
      }
      window.clearTimeout(retry);
      if (revealReviewUpdate && reply) {
        if (!revealed) {
          followThread.current = false;
          thread.scrollTop += reply.getBoundingClientRect().top - thread.getBoundingClientRect().top;
          reply.focus({ preventScroll: true });
          revealed = doc.activeElement === reply;
          if (!revealed) return;
        }
      } else {
        if (doc.querySelector("dialog:modal, .overlay:not([hidden])")) {
          present(false);
          dialogObserver.observe(doc.body, {
            subtree: true,
            childList: true,
            attributeFilter: ["open", "hidden"],
          });
          return;
        }
        dialogObserver.disconnect();
        // The PR snapshot and conversation can arrive separately.
        if (!reply) {
          present(followThread.current);
          return;
        }
        if (!body || !clip) return;
        const viewport = thread.getBoundingClientRect();
        const content = body.getBoundingClientRect();
        const bounds = clip.getBoundingClientRect();
        const visibleHeight =
          Math.min(viewport.bottom, bounds.bottom, content.bottom) -
          Math.max(viewport.top, bounds.top, content.top);
        // A long update can be read a screenful at a time.
        if (visibleHeight <= 0 || visibleHeight < Math.min(content.height, MIN_VISIBLE_REPLY_HEIGHT)) {
          present(
            followThread.current && reply.getAnimations().some(({ playState }) => playState === "running"),
          );
          return;
        }
        present(true);
      }
      acknowledging = true;
      void onViewReviewUpdate(pr.key, reviewUpdateMessageId).then((viewed) => {
        if (!active || viewed) return;
        acknowledging = false;
        present(false);
        // Native focus can change between the renderer's check and the IPC call.
        retry = window.setTimeout(view, VIEW_RETRY_MS);
      });
    };
    const dialogObserver = new MutationObserver(view);
    // A disclosure above the reply can move it into view without scrolling or resizing it.
    let replyObserver: IntersectionObserver | undefined;
    const resizeObserver =
      body &&
      new ResizeObserver(() => {
        const height = body.getBoundingClientRect().height;
        replyObserver?.disconnect();
        replyObserver = new IntersectionObserver(view, {
          root: thread,
          threshold: height > 0 ? Math.min(1, MIN_VISIBLE_REPLY_HEIGHT / height) : 1,
        });
        replyObserver.observe(body);
      });
    if (body) resizeObserver?.observe(body);
    view();
    doc.addEventListener("visibilitychange", view);
    window.addEventListener("focus", view);
    window.addEventListener("blur", view);
    if (!revealReviewUpdate) {
      thread.addEventListener("scroll", view);
      reply?.addEventListener("animationend", view);
    }
    return () => {
      active = false;
      present(false);
      window.clearTimeout(retry);
      doc.removeEventListener("visibilitychange", view);
      window.removeEventListener("focus", view);
      window.removeEventListener("blur", view);
      thread.removeEventListener("scroll", view);
      reply?.removeEventListener("animationend", view);
      dialogObserver.disconnect();
      replyObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [
    hasReviewUpdateReply,
    onPresentReviewUpdate,
    onViewReviewUpdate,
    pr.key,
    revealReviewUpdate,
    reviewUpdate,
    reviewUpdateMessageId,
    requestedUpdateId,
  ]);

  // Size the composer to its content; CSS caps it at 8 lines.
  useLayoutEffect(() => {
    const box: HTMLTextAreaElement | null = composerRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft, reviewer, showIssues]);

  useEffect(() => {
    let live: boolean = true;
    if (!attached) return;
    void window.reviewBuddy.getPrFiles(pr.key).then((index: PrFileIndex | null) => {
      if (live) setFiles({ key: filesKey, index });
    });
    return () => {
      live = false;
    };
  }, [attached, pr.key, baseSha, filesKey]);

  // PRs with a Sync in flight; the IPC call resolves when the (possibly shared) poll settles.
  const [syncingKeys, setSyncingKeys] = useState<ReadonlySet<string>>(new Set());
  const canSync: boolean = attached && isPolledSection(pr.section);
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

  function typeInComposer(event: KeyboardEvent<HTMLElement>): void {
    if (viewing) return;
    const box = composerRef.current;
    if (
      !box ||
      box.disabled ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      [...event.key].length !== 1
    )
      return;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      target.isContentEditable ||
      target.closest("input, textarea, select, .chat-permissions")
    )
      return;
    if (event.key === " " && (threadRef.current?.contains(target) || target.closest("button, summary, a")))
      return;
    event.preventDefault();
    box.focus();
    box.setRangeText(event.key, box.selectionStart, box.selectionEnd, "end");
    picker.edit(box);
  }

  function send(): void {
    if (!draft.trim() || reviewer) return;
    picker.close();
    onSend();
  }

  const queuedCount: number = activity?.queuedMessageIds.length ?? 0;
  const queueStatus =
    !reviewerId && activity
      ? `${queuedCount > 0 ? ` · ${queuedCount} message(s) queued` : ""}${activity.pendingFollowUp ? " · follow-up pending" : ""}`
      : "";
  const workingText = `${reviewer || agentName} is ${!reviewerId && activity?.stopping ? "stopping" : "working"}${queueStatus}`;

  return (
    <ViewerContext value={viewerActions}>
      <section className="content" aria-label={`Conversation for ${pr.key}`} onKeyDown={typeInComposer}>
        <header className="pr-header">
          <h1>{pr.title}</h1>
          <div className="meta">
            {attached && (
              <>
                {" "}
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
                {issues.length > 0 && (
                  <span>
                    {open} / {issues.length} local issues open
                  </span>
                )}
                <TagChips pr={pr} />
              </>
            )}
            <span className="actions">
              {attached && (
                <>
                  <Tooltip content={canSync ? "Poll GitHub now" : ""}>
                    <button
                      className={`btn sync${syncing ? " busy" : ""}`}
                      onClick={sync}
                      disabled={!canSync || syncing}
                      aria-busy={syncing}
                    >
                      <SyncIcon className="sync-icon" />
                      Sync
                    </button>
                  </Tooltip>
                  <button className="btn" onClick={() => void window.reviewBuddy.openExternal(pr.url)}>
                    <GitHubIcon />
                    GitHub
                  </button>
                </>
              )}
              {!attached && (
                <button className="btn" type="button" onClick={() => onSetChatDone(!pr.done)}>
                  <ArchiveIcon />
                  {pr.done ? "Unarchive" : "Archive"}
                </button>
              )}
              {attached && (
                <Tooltip
                  content={
                    activity?.running
                      ? "Stop the running turn to reset this conversation"
                      : "Reset conversation"
                  }
                >
                  <button
                    className="btn icon"
                    aria-label="Reset conversation"
                    disabled={activity?.running}
                    onClick={() => void window.reviewBuddy.resetConversation(pr.key)}
                  >
                    <ResetIcon />
                  </button>
                </Tooltip>
              )}
              <Tooltip content={conversationsLabel}>
                <button
                  className="btn icon"
                  aria-label={conversationsLabel}
                  popoverTarget="conversations"
                  disabled={reviewers.size === 0}
                >
                  <ConversationsIcon />
                </button>
              </Tooltip>
              {hiddenConversationCount > 0 && (
                <span className="badge-count" aria-hidden="true">
                  {hiddenConversationCount}
                </span>
              )}
              {attached && (
                <Tooltip content="Diff">
                  <button
                    className="btn icon"
                    aria-label="Diff"
                    onClick={() => viewerActions.open({ kind: "files", path: "" }, false)}
                  >
                    <DiffIcon />
                  </button>
                </Tooltip>
              )}
              <Tooltip content={attached ? "Close review" : "Close conversation"}>
                <button
                  className="btn icon"
                  aria-label={attached ? "Close review" : "Close conversation"}
                  onClick={onClose}
                >
                  ×
                </button>
              </Tooltip>
              <div
                popover="auto"
                id="conversations"
                className="popup"
                onClick={(e) => e.currentTarget.hidePopover()}
              >
                <button aria-pressed={!reviewerId && showThread} onClick={() => select("")}>
                  ReviewBuddy (main)
                </button>
                {[...reviewers].map(([id, name]) => (
                  <button key={id} aria-pressed={id === reviewerId && !viewing} onClick={() => select(id)}>
                    <span>
                      {name}
                      {nativeStatuses.has(id) && ` · ${nativeStatuses.get(id)}`}
                    </span>
                    {!visibleTabs.includes(id) && (
                      <span className="conversation-dot" role="img" aria-label="No open tab" />
                    )}
                  </button>
                ))}
                <button
                  className="popup-action"
                  onClick={() => setTabs((current) => [...new Set([...current, ...reviewers.keys()])])}
                >
                  Open all reviewers
                </button>
              </div>
            </span>
          </div>
          {attached && pr.summary && (
            <div className="summary">
              <div className="summary-label">Summary</div>
              <Markdown source={pr.summary} fileIndex={fileIndex} />
            </div>
          )}
        </header>
        <nav className="review-tabs" aria-label="Review tabs">
          <button aria-pressed={!reviewerId && showThread} onClick={() => select("")}>
            Agent
            {needsApproval.has("") ? (
              <ApprovalDot />
            ) : (
              timedOutChats.has("") && <ApprovalDot label="Permission escalation timed out" />
            )}
          </button>
          {attached && (
            <button aria-pressed={showIssues && !viewing} onClick={() => select("issues")}>
              Issues{open > 0 && " · " + open}
            </button>
          )}
          {visibleTabs.map((id) => {
            const closable = tabs.includes(id) && !needsApproval.has(id) && !timedOutChats.has(id);
            const close = (): void => {
              setTabs(tabs.filter((t) => t !== id));
              if (reviewerId === id) select("");
            };
            return (
              <span key={id} onAuxClick={closable ? onMiddleClick(close) : undefined}>
                <button aria-pressed={reviewerId === id && !viewing} onClick={() => select(id)}>
                  {reviewers.get(id)}
                  {needsApproval.has(id) ? (
                    <ApprovalDot />
                  ) : (
                    timedOutChats.has(id) && <ApprovalDot label="Permission escalation timed out" />
                  )}
                </button>
                {closable && (
                  <button aria-label={"Close " + reviewers.get(id)} onClick={close}>
                    ×
                  </button>
                )}
              </span>
            );
          })}
          {viewers.tabs.map((tab) => {
            const { id, path, preview } = tab;
            const active = id === viewers.active;
            const title = viewerTitle(tab);
            const close = (): void => updateViewers(pr.key, (tabs) => closeViewer(tabs, id));
            return (
              <span key={id} data-preview={preview || undefined} onAuxClick={onMiddleClick(close)}>
                <Tooltip
                  content={preview ? `${path} · Double-click to keep this tab` : path || "Files changed"}
                >
                  <button
                    ref={active ? viewerTabRef : undefined}
                    aria-pressed={active}
                    onClick={() => updateViewers(pr.key, (tabs) => ({ ...tabs, active: id }))}
                    onDoubleClick={() => updateViewers(pr.key, (tabs) => keepViewer(tabs, id))}
                  >
                    {title}
                  </button>
                </Tooltip>
                {preview && (
                  <button
                    className="keep-tab"
                    aria-label={"Keep " + title + " open"}
                    onClick={(event) => {
                      event.currentTarget.parentElement?.querySelector("button")?.focus();
                      updateViewers(pr.key, (tabs) => keepViewer(tabs, id));
                    }}
                  >
                    Keep
                  </button>
                )}
                <button aria-label={"Close " + title} onClick={close}>
                  ×
                </button>
              </span>
            );
          })}
        </nav>
        {viewers.tabs.map((tab) => (
          <section
            key={tab.id}
            ref={tab.id === viewers.active ? viewerRef : undefined}
            className="viewer"
            aria-label={viewerTitle(tab)}
            hidden={tab.id !== viewers.active}
          >
            {tab.kind === "files" && <DiffFilesViewer />}
            {tab.kind === "diff" && <DiffViewer tab={tab} />}
            {tab.kind === "file" && <FileViewer tab={tab} />}
          </section>
        ))}
        {/* Stays mounted behind a diff or file, so that it keeps its scroll position. */}
        <div className="conversation-view" hidden={viewing}>
          {attached && showIssues ? (
            <Issues
              prKey={pr.key}
              repo={pr.repo}
              headSha={pr.headSha}
              issues={issues}
              targetId={targetIssue}
              fileIndex={fileIndex}
              discuss={(issue) => {
                attach(issue);
                select("");
                requestAnimationFrame(() => composerRef.current?.focus());
              }}
              post={onPostComment}
            />
          ) : (
            <>
              <div
                id="conversation"
                className="thread"
                ref={threadRef}
                tabIndex={0}
                aria-live="polite"
                onScroll={(event) => {
                  const thread = event.currentTarget;
                  followThread.current = thread.scrollHeight - thread.scrollTop - thread.clientHeight <= 24;
                }}
              >
                {messages?.length === 0 && (
                  <div className="msg activity">
                    {attached
                      ? "No activity yet."
                      : "Send a message to start a conversation with ReviewBuddy."}
                  </div>
                )}
                {entries.map(({ message, reasoning }) => {
                  const entering =
                    !message.recoveredPermissionTimeout &&
                    message.id > appendedAfter &&
                    !settled.has(message.id);
                  const timeoutTarget = revealTimeout && message.id === timeoutTargetId;
                  return (
                    <div
                      key={
                        message.permissionTimeoutRequestId === undefined
                          ? message.id
                          : `permission-timeout:${message.permissionTimeoutRequestId}`
                      }
                      ref={
                        timeoutTarget
                          ? timeoutRef
                          : message.id === reviewUpdateMessageId
                            ? reviewUpdateRef
                            : undefined
                      }
                      role={message.role === "agent" ? "article" : undefined}
                      tabIndex={message.role === "agent" || message.role === "system" ? -1 : undefined}
                      className={`msg-slot${entering ? " enter" : ""}`}
                      onAnimationEnd={(event) => {
                        if (event.target === event.currentTarget) {
                          setSettled((ids) => new Set(ids).add(message.id));
                        }
                      }}
                    >
                      <div className="msg-clip">
                        {reasoning ? (
                          <details className="reasoning">
                            <summary>Reasoning</summary>
                            <ReactMarkdown
                              allowedElements={["p", "strong", "em", "ul", "ol", "li", "pre", "code", "br"]}
                              unwrapDisallowed
                            >
                              {reasoning.join("\n\n")}
                            </ReactMarkdown>
                          </details>
                        ) : timedOutIds.has(message.id) ? (
                          <PermissionTimeoutMessage message={message} />
                        ) : message.role === "activity" && message.body === REPO_NOT_CONFIGURED ? (
                          <RepoSetupCard repo={repo} onAdd={onAddRepo} />
                        ) : message.role === "activity" && message.body === CHECKOUT_NOT_USED ? (
                          <CheckoutNotUsedCard
                            onRestart={() => void window.reviewBuddy.resetConversation(pr.key, true)}
                          />
                        ) : (
                          <MessageView
                            message={message}
                            issue={issues.find(({ id }) => id === message.issueId)}
                            agentName={reviewer || agentName}
                            select={select}
                            onOpenIssue={(id) => {
                              select("issues");
                              setTargetIssue(id);
                            }}
                            fileIndex={fileIndex}
                            queued={activity?.queuedMessageIds.includes(message.id) ?? false}
                            beforeReset={message.id < resetId}
                            reviewerStatus={reviewerCardStatus(
                              message,
                              allMessages ?? [],
                              activity?.runningReviewers ?? [],
                            )}
                            onPostQuestions={attached ? onPostComment : undefined}
                            skills={skills}
                            reducedMotion={reducedMotion}
                            followDetails={followDetails}
                            entering={entering}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
                {running && (
                  <div className="status">
                    <div className="msg-clip">
                      <StatusText key={reviewerId} text={workingText} animate={!reducedMotion} working>
                        {workingText}
                      </StatusText>
                    </div>
                  </div>
                )}
              </div>
              <div>
                {!reviewer && !!allMessages?.length && (
                  <TipCard
                    conversation={pr.key}
                    follow={followDetails}
                    lastReply={allMessages.findLast((m) => m.role === "agent")?.id}
                  />
                )}
                {chatPermissions.length > 0 && (
                  <div className="chat-permissions" aria-label="Pending agent approvals">
                    {chatPermissions.map((request) => (
                      <PermissionCard
                        key={request.id}
                        request={request}
                        ref={request.id === approvalChat?.id ? approvalRef : undefined}
                      />
                    ))}
                  </div>
                )}
                {attachment && !reviewer && (
                  <div className="issue-attachment">
                    <span>
                      Discuss · {attachment.code || "#" + attachment.id} · {attachment.body}
                    </span>
                    <button className="btn icon" aria-label="Remove attachment" onClick={() => attach()}>
                      ×
                    </button>
                  </div>
                )}
                <div className="composer">
                  <div className="composer-input">
                    {picker.menu}
                    <textarea
                      ref={composerRef}
                      disabled={!!reviewer}
                      value={reviewer ? "" : draft}
                      placeholder={
                        reviewer
                          ? "Read-only conversation"
                          : attachment
                            ? `Discuss this issue… (${NEWLINE_HINT} to send)`
                            : !attached
                              ? "Message ReviewBuddy…"
                              : `Ask ${agentName} about this PR… (↵ to send, ${NEWLINE_HINT} for a new line)`
                      }
                      aria-label="Message the agent"
                      aria-autocomplete="list"
                      aria-controls={picker.listId}
                      aria-activedescendant={picker.activeId}
                      onBlur={picker.close}
                      onSelect={(event) => picker.select(event.currentTarget)}
                      onChange={(event) => picker.edit(event.currentTarget)}
                      onKeyDown={(event) => {
                        if (picker.handleKey(event)) return;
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
                        picker.edit(textarea);
                      }}
                    />
                  </div>
                  <div className="composer-actions">
                    <button
                      className="btn primary magenta"
                      onClick={send}
                      disabled={!!reviewer || !draft.trim()}
                    >
                      Send
                    </button>
                    {paused ? (
                      <button className="btn" onClick={() => void window.reviewBuddy.resumeTurns(pr.key)}>
                        Resume
                      </button>
                    ) : (
                      <button
                        className="btn"
                        disabled={stoppableTurn === undefined}
                        onClick={() => {
                          if (stoppableTurn !== undefined)
                            void window.reviewBuddy.stopTurn(pr.key, reviewerId, stoppableTurn);
                        }}
                      >
                        Stop
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </section>
    </ViewerContext>
  );
}
