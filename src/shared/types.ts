// Domain types shared by the Electron main process, preload bridge, and React renderer.

import type { GhAuthView } from "./ghAuth";

/** Identifier of one of the five fixed queue sections, in display order. */
export type SectionId = "untriaged" | "needsReview" | "quickGlance" | "waitingOnAuthor" | "done";

/** All sections in the order they are displayed; Done is always last. */
export const SECTION_IDS: readonly SectionId[] = [
  "untriaged",
  "needsReview",
  "quickGlance",
  "waitingOnAuthor",
  "done",
];

/** The agent's bottom-line advice about the whole PR, from least to most attention needed (then reject). */
export type Recommendation = "approve" | "quickGlance" | "needsReview" | "reject";

/** All recommendations, for validating agent output. */
export const RECOMMENDATIONS: readonly Recommendation[] = ["approve", "quickGlance", "needsReview", "reject"];

/** Human-readable recommendation titles keyed by recommendation id. */
export const RECOMMENDATION_TITLES: Readonly<Record<Recommendation, string>> = {
  approve: "Approve",
  quickGlance: "Quick glance",
  needsReview: "Needs review",
  reject: "Reject",
};

/** Human-readable section titles keyed by section id. */
export const SECTION_TITLES: Readonly<Record<SectionId, string>> = {
  untriaged: "Untriaged",
  needsReview: "Needs review",
  quickGlance: "Quick glance",
  waitingOnAuthor: "Waiting on author",
  done: "Done",
};

/** GitHub lifecycle state of a pull request as ReviewBuddy tracks it. */
export type PrState = "open" | "draft" | "merged" | "closed";

/** Rolled-up GitHub Actions / status-check result for a PR head commit. */
export type CiStatus = "passing" | "failing" | "pending" | "none";

/** Result of a completed CI run. */
export type CiResult = "passing" | "failing";

/** Light/dark preference stored in the config file; `system` follows the OS. */
export type ThemePreference = "system" | "light" | "dark";

/** Text cursor shape in the chat composer. */
export type CursorPreference = "bar" | "block" | "underscore";

/** Concrete theme applied to the UI after resolving a preference. */
export type ResolvedTheme = "light" | "dark";

/** Repository-qualified pull request reference parsed from user input. */
export interface PrRef {
  /** Repository in `owner/name` form. */
  repo: string;
  /** Pull request number within the repository. */
  number: number;
}

export interface Chat {
  detached: true;
  key: string;
  title: string;
  done: boolean;
}
export type Tip = "mcp" | "checkout" | "reviewers" | "platform";

/** One pull request tracked in the queue, as persisted in the state database. */
export interface TrackedPr {
  mine?: boolean;
  /** Stable key in `owner/name#number` form; unique across the queue. */
  key: string;
  /** Repository in `owner/name` form. */
  repo: string;
  /** Pull request number within the repository. */
  number: number;
  /** Latest known PR title. */
  title: string;
  /** Canonical https GitHub URL for the PR. */
  url: string;
  /** GitHub login of the PR author. */
  author: string;
  /** Latest known lifecycle state. */
  state: PrState;
  /** Section the item currently sits in. */
  section: SectionId;
  /** Zero-based order within its section; contiguous after every move. */
  position: number;
  /** Head commit SHA last observed by the poller, or empty before the first fetch. */
  headSha: string;
  /** Tip of the base branch last observed by the poller, or empty before the first fetch. */
  baseSha: string;
  /** Head commit SHA the agent last reviewed; empty until the first look completes. */
  lastReviewedSha: string;
  /** Login of whoever authored the latest head commit, used in reclassification notes. */
  headAuthor: string;
  /** Rolled-up CI status of the head commit. */
  ciStatus: CiStatus;
  /** Short human description of the CI rollup, e.g. "4 of 6 checks done". */
  ciDetail: string;
  /** Result of the last completed CI run on any head commit; null until one completes. */
  lastCiResult: CiResult | null;
  /** Number of review threads opened by the configured reviewer. */
  threadsTotal: number;
  /** How many of those reviewer threads are unresolved. */
  threadsUnresolved: number;
  /** Agent-written markdown summary shown at the top of the content pane. */
  summary: string;
  /** Agent triage tag (e.g. "Trivial", "Complex"); empty until classified. */
  triageTag: string;
  /** Main-agent reply explaining the latest unviewed follow-up that changed the review. */
  reviewUpdateMessageId?: number;
  /** Tags the user added, oldest first; never repeats a tag (case-insensitively) or the triage tag. */
  userTags: string[];
  /** ISO timestamp when the PR was added. */
  addedAt: string;
  /** ISO timestamp of the last persisted change to this row. */
  updatedAt: string;
}

/** Who authored a conversation entry. */
export type MessageRole = "user" | "agent" | "implementer" | "activity" | "system" | "reasoning" | "tool";

/** State of a trusted additional reviewer request. */
export type ReviewerRequestStatus = "pending" | "queued" | "running" | "completed" | "retry";

export interface ToolCallDetails {
  input: string;
  output?: string;
}

export interface MessageDetails {
  prompt?: string;
  toolCall?: ToolCallDetails;
}

/** What the agent did to an issue, shown as a card in the conversation; a verdict records its reason. */
export type IssueEvent = "created" | "resolved" | IssueResolution;

/** One entry in a PR's conversation thread or activity feed. */
/** The comparison an agent read, which its line numbers refer to. */
export interface ReviewedDiff {
  head: string;
  /** Base branch commit for a whole-PR diff, or the older commit of an increment. Empty when unknown. */
  base: string;
}

export interface ConversationMessage {
  reviewed?: ReviewedDiff;
  reviewer?: string;
  hasPrompt?: boolean;
  toolCall?: "pending" | "complete" | "unavailable";
  /** Session-local identity shared by a timeout notice before and after saving. */
  permissionTimeoutRequestId?: number;
  recoveredPermissionTimeout?: true;
  launch?: string;
  reviewerRequest?: ReviewerRequestStatus;
  /** Issue this entry reports on; set together with `issueEvent`. */
  issueId?: number;
  issueEvent?: IssueEvent;
  /** Originating approval card or chat review request for a persisted outcome. */
  reviewerRequestId?: number;
  /** Fingerprint of the PR revision and patch supplied to a specialist. */
  reviewerDiff?: string;
  /** App Server child thread that produced this activity or reply. */
  nativeThreadId?: string;
  /** Database row id; increases with insertion order. */
  id: number;
  /** Key of the PR the message belongs to. */
  prKey: string;
  /** Author category, which controls rendering. */
  role: MessageRole;
  /** Markdown body. Agent messages may contain `reviewbuddy-*` directive blocks. */
  body: string;
  /** ISO timestamp of creation. */
  createdAt: string;
}

/** Review state of an agent-proposed configuration change. */
export type ProposalStatus = "pending" | "approved" | "rejected";

/** Config keys an agent may propose to change; anything else is rejected at parse time. */
export type ProposableConfigKey =
  | "working_directory"
  | "add_reviewer"
  | "default_repo"
  | "personal_code_paths"
  | "poll_interval_seconds"
  | "memory";

export type MemoryScope = "global" | "repository";

/** Lasting reviewer guidance; `repo` is empty when it can only be global. */
export interface MemoryProposal {
  scope: MemoryScope;
  repo: string;
  name: string;
  text: string;
}

/** An agent-proposed configuration change awaiting the user's decision. */
export interface ConfigProposal {
  /** Database row id. */
  id: number;
  /** PR conversation the proposal came from, or empty when not PR-specific. */
  prKey: string;
  /** TOML key to change. */
  key: ProposableConfigKey;
  /** Proposed new value; including the target repository for scoped additions. */
  value:
    | string
    | number
    | string[]
    | { repo: string; path: string }
    | MemoryProposal
    | Pick<Reviewer, "repo" | "name" | "trigger" | "instruction">;
  /** Agent's explanation for the change. */
  reason: string;
  /** Current decision state. */
  status: ProposalStatus;
  /** ISO timestamp of creation. */
  createdAt: string;
}

/** ID shared by the conversation picker and its live turn state. */
export function reviewerConversationId(name: string, nativeThreadId?: string): string {
  return nativeThreadId ? `native:${nativeThreadId}` : `reviewer:${name}`;
}

/** Whether the agent is working on a PR's conversation. */
export interface AgentActivity {
  /** True while a turn is in flight. */
  running: boolean;
  /** True when new GitHub activity is waiting for a follow-up turn. */
  pendingFollowUp: boolean;
  /** IDs of user messages queued behind the running turn. */
  queuedMessageIds: number[];
  runningReviewers?: string[];
  paused?: boolean;
  /** True while a turn is still settling after Stop. */
  stopping?: boolean;
  /** IDs of active turns, keyed by conversation ID (empty for the main conversation). */
  stoppableTurns?: Record<string, number>;
}

/** User-facing subset of the configuration shown in the renderer. */
export interface ConfigView {
  reviewAgents: Reviewer[];
  /** Repository used for bare PR numbers, or empty when unset. */
  defaultRepo: string;
  /** Lowercase names of repositories with a configured checkout. */
  checkoutRepos: string[];
  /** Theme preference. */
  theme: ThemePreference;
  /** Saved composer cursor shape. */
  cursor: CursorPreference;
  /** Whether the review queue shows Done PRs and archived conversations. */
  showDone: boolean;
  /** Saved queue column width in CSS pixels, before clamping to the window. */
  listWidth: number;
  /** Seconds between GitHub polls. */
  pollIntervalSeconds: number;
  /** Saved `agent_platform`, or `unknown` when the config could not be loaded. */
  agentPlatform: AgentPlatform | "unknown";
  /** Absolute path of the TOML config file. */
  configPath: string;
  /** Absolute path of the SQLite state database. */
  databasePath: string;
  /** Why the config file is unreadable (changes cannot be saved), or empty when it is fine. */
  configError: string;
  /** `prefers_reduced_motion` from the config: true or false override the OS; null follows it. */
  prefersReducedMotion: boolean | null;
}

/** Everything the renderer needs to draw the queue. */
export interface AppSnapshot {
  chats: Chat[];
  autoApprove: boolean;
  permissions: ToolPermission[];
  unseenPermissionTimeouts: PermissionTimeoutNotice[];
  /** All tracked PRs, sorted by section then position. */
  prs: TrackedPr[];
  /** Pending config proposals. */
  proposals: ConfigProposal[];
  /** Agent activity keyed by PR key; missing keys are idle. */
  activity: Record<string, AgentActivity>;
  /** Current configuration. */
  config: ConfigView;
  /** True when running with seeded demo data and fake integrations. */
  demo: boolean;
  /** Whether `gh` is installed and signed in, as last observed. */
  ghAuth: GhAuthView;
}

/** Result of a request that writes the config file. */
export type SaveResult = { ok: true } | { ok: false; error: string };

export type PostCommentResult = SaveResult | { ok: false; error: string; uncertain: true };

/** Activity message that marks where a conversation was reset. */
export const CONVERSATION_RESET = "Conversation reset. The agent no longer sees earlier messages.";

/** The activity entry that the conversation shows as a card for adding the PR's repository to the config. */
export const REPO_NOT_CONFIGURED =
  "This repository is not in your config. Add it with a working directory so reviews can read a local checkout.";
/** The activity entry that the conversation shows as a card for restarting with a newly added checkout. */
export const CHECKOUT_NOT_USED =
  "A local checkout was configured for this repo while the agent was active. Restart the conversation to have the agent use it.";

export const COMMENT_OUTCOME_UNKNOWN =
  "ReviewBuddy could not confirm whether GitHub posted the comment. Check the PR before posting again.";

/** Result of deleting long-finished PRs on request. */
export type DeleteOldResult =
  /** `threadsLeft` counts the threads that could not be deleted yet; a later run retries. */
  | { ok: true; prs: number; chats: number; threadsLeft?: Partial<Record<AgentPlatform, number>> }
  | { ok: false; error: string };

/** Result of an add-PR request. */
export type AddPrResult =
  /** `added` has the keys of the PRs a stack added, even when others failed; it is absent for a single PR. */
  | { ok: true; key: string; alreadyTracked?: true; added?: string[] }
  | { ok: false; error: string; added?: string[] };

/** Program that runs agent turns: `codex`, `claude`, or `fake` for canned replies. */
export type AgentPlatform = "codex" | "claude" | "fake";

export const PLATFORM_NAMES: Readonly<Record<AgentPlatform, string>> = {
  codex: "Codex",
  claude: "Claude",
  fake: "Fake agent",
};

/** Model names and reasoning levels are specific to a platform. Blank values inherit. */
export interface ReviewerModel {
  model: string;
  reasoning: string;
}

export interface Reviewer {
  repo: string;
  name: string;
  trigger: string;
  instruction: string;
  codex: ReviewerModel;
  claude: ReviewerModel;
}

export interface IssueFields {
  body: string;
  file?: string;
  line?: number;
  endLine?: number;
  priority?: string;
  code?: string;
}
export type IssueResolution = "fixed" | "notWorthFixing";
export const ISSUE_RESOLUTION_TITLES: Record<IssueResolution, string> = {
  fixed: "Fixed",
  notWorthFixing: "Not worth fixing",
};

/** One file's diff in a PR, or why there is none. */
export type FileDiffResult =
  | {
      ok: true;
      path: string;
      previousPath?: string;
      /** True when the PR deletes the file. */
      removed: boolean;
      /** Unified-diff hunks; may be empty. */
      patch: string;
      /** Explains an empty or partial patch; empty otherwise. */
      note: string;
      /** The file in GitHub's review of the PR. */
      url: string;
    }
  | { ok: false; error: string };

/** A file's text at the PR's head, or why there is none. */
export type FileContentResult =
  /** `url` shows the file at that commit on GitHub. */
  { ok: true; path: string; text: string; url: string } | { ok: false; error: string };

/** Whether a file opened in the user's editor. `readOnly` when it is a copy, not the file in their checkout. */
export type OpenInEditorResult = { ok: true; readOnly: boolean } | { ok: false; error: string };

/** Whether a coding agent's response was queued. */
export type IssueResponseResult = { ok: true; id: number } | { ok: false; error: string };

/** A coding agent's answer to one issue, sent through MCP, and ReviewBuddy's reply. */
export interface IssueResponse {
  id: number;
  issueId: number;
  message: string;
  /** PR head when the response was sent. */
  headSha: string;
  status: "pending" | "answered" | "failed";
  /** ReviewBuddy's reply, or why there is none. */
  reply: string;
}

export interface Issue extends IssueFields {
  id: number;
  source: string;
  status: "open" | "resolved";
  /** Why ReviewBuddy closed it after the coding agent responded; absent otherwise. */
  resolution?: IssueResolution;
  /** Head revision against which the saved lines were reviewed, when known. */
  locationHeadSha?: string;
}

export type IssueLocation = Pick<Issue, "file" | "line" | "endLine" | "locationHeadSha">;

/** Line or inclusive range on the head side of a PR diff. */
export interface CommentLocation {
  issueId: number;
  file: string;
  line: number;
  endLine?: number;
  headSha: string;
}

export type PermissionTimeoutNotice = Pick<ToolPermission, "id" | "key" | "conversationId"> & {
  /** The panel that expired in this session, when available. */
  requestId?: number;
};

export interface ToolPermission {
  id: number;
  key: string;
  conversationId: string;
  /** Whether the approval card has yet to come into view. */
  needsAttention: boolean;
  scope?: "turn";
  readPaths?: string[];
  tool: string;
  detail: string;
}
