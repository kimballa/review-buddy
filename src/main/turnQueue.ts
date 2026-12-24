// Per-PR agent turn scheduling: one turn at a time, queued user messages, collapsed follow-ups.

import type { AgentActivity, ConversationMessage } from "../shared/types";
import { log } from "./log";

interface FollowUpWork {
  activity: string[];
  newRevision: boolean;
}

/** Work for one agent turn. */
export type TurnJob =
  | { kind: "firstLook" }
  | { kind: "chat"; messages: string[] }
  | ({ kind: "followUp" } & FollowUpWork)
  | { kind: "issueResponse"; responseId: number }
  | { kind: "reviewerSelection"; requestId: number }
  | { kind: "reviewers"; requestId: number };

/** Executes one turn; rejections are logged and do not stop the queue. */
/** Short name of a job kind for the log. */
const JOB_NAMES: Readonly<Record<TurnJob["kind"], string>> = {
  firstLook: "first look",
  chat: "chat",
  followUp: "follow-up",
  issueResponse: "issue response",
  reviewerSelection: "reviewer selection",
  reviewers: "additional reviewers",
};

export type TurnRunner = (prKey: string, job: TurnJob) => Promise<void>;

type QueuedMessage = Pick<ConversationMessage, "id" | "body">;

interface PrQueueState {
  running?: TurnJob;
  firstLookPending: boolean;
  followUpPending: boolean;
  newRevision: boolean;
  activity: string[];
  messages: QueuedMessage[];
  activeChat: QueuedMessage[];
  chatPaused: boolean;
  paused: boolean;
  stopping?: boolean;
  reviewerSelectionRequest?: number;
  issueResponses: Set<number>;
  reviewerRequests: Set<number>;
  idleWaiters: Array<() => void>;
}

/**
 * Schedules agent turns so each PR conversation runs at most one turn at a time.
 *
 * While a turn runs, new user messages queue and new GitHub activity is recorded as pending. When
 * the turn ends, a new revision takes priority so chat sees its patch. Otherwise queued messages
 * run first as a single chat turn, then any pending activity runs
 * as a single follow-up turn covering everything since the last reviewed commit. Responses from the
 * coding agent and additional reviewers run after the follow-up. A pending first look always runs first.
 */
export class TurnQueue {
  private readonly run: TurnRunner;
  private readonly onChange: (prKey: string) => void;
  private readonly states: Map<string, PrQueueState> = new Map();

  /**
   * Creates a queue.
   *
   * @param run Turn executor.
   * @param onChange Called whenever a PR's activity state changes (for UI refresh).
   */
  constructor(run: TurnRunner, onChange: (prKey: string) => void = () => undefined) {
    this.run = run;
    this.onChange = onChange;
  }

  private state(prKey: string): PrQueueState {
    let state: PrQueueState | undefined = this.states.get(prKey);
    if (!state) {
      state = {
        firstLookPending: false,
        followUpPending: false,
        newRevision: false,
        activity: [],
        messages: [],
        activeChat: [],
        chatPaused: false,
        paused: false,
        issueResponses: new Set(),
        reviewerRequests: new Set(),
        idleWaiters: [],
      };
      this.states.set(prKey, state);
    }
    return state;
  }

  /**
   * Requests the first-look turn for a newly added PR.
   *
   * @param prKey PR key.
   */
  requestFirstLook(prKey: string): void {
    this.state(prKey).firstLookPending = true;
    log.info("agent", `${prKey} first look requested`);
    this.pump(prKey);
  }

  /**
   * Records new GitHub activity; it runs now if idle, otherwise after the current turn.
   *
   * Repeated requests before the follow-up starts collapse into one turn whose job lists every note.
   *
   * @param prKey PR key.
   * @param note Short description of the activity, e.g. "2 new commits". Omit to resume saved activity.
   * @param newRevision Run before queued chat so it sees the latest patch.
   */
  requestFollowUp(prKey: string, note?: string, newRevision = false): void {
    const state: PrQueueState = this.state(prKey);
    if (!note && state.running?.kind === "followUp" && !state.stopping) return;
    const collapsed: boolean = state.followUpPending;
    state.followUpPending = true;
    state.newRevision ||= newRevision;
    if (note) state.activity.push(note);
    log.info(
      "agent",
      note
        ? collapsed
          ? `${prKey} follow-up already pending; merged new activity (${state.activity.length} notes): ${note}`
          : `${prKey} follow-up requested: ${note}`
        : `${prKey} deferred follow-up requested`,
    );
    this.pump(prKey);
  }

  /**
   * Submits a user message; it runs now if idle, otherwise queues behind the current turn.
   *
   * @param prKey PR key.
   * @param message Saved user message.
   */
  submitMessage(prKey: string, message: QueuedMessage): void {
    const state: PrQueueState = this.state(prKey);
    state.chatPaused = false;
    state.paused = false;
    state.messages.push(message);
    if (state.running) {
      log.info("agent", `${prKey} message queued behind the running turn (${state.messages.length} queued)`);
    }
    this.pump(prKey);
  }

  restorePendingChat(prKey: string, message: QueuedMessage): void {
    this.state(prKey).messages.push(message);
  }

  restorePendingFollowUp(prKey: string, newRevision: boolean): void {
    const state = this.state(prKey);
    state.followUpPending = true;
    state.newRevision ||= newRevision;
  }

  startPending(): void {
    for (const key of this.activeKeys()) this.pump(key);
  }

  activeChatIds(prKey: string): number[] {
    return this.state(prKey).activeChat.map(({ id }) => id);
  }

  /** Leave the running turn in place until it settles, even if tracking resumes immediately. */
  cancelPending(prKey: string): Set<number> {
    const state = this.state(prKey);
    state.firstLookPending = state.followUpPending = state.newRevision = false;
    state.messages = [];
    state.activeChat = [];
    state.chatPaused = false;
    state.paused = false;
    state.activity = [];
    state.reviewerSelectionRequest = undefined;
    const requests = state.reviewerRequests;
    state.reviewerRequests = new Set();
    return requests;
  }

  /** Drops an idle PR's state, including any paused or queued work. */
  forget(prKey: string): void {
    const state = this.states.get(prKey);
    if (!state || state.running) return;
    this.states.delete(prKey);
    for (const resolve of state.idleWaiters) resolve();
  }

  /** Restore the original IDs and order of chat messages that have yet to reach the agent. */
  restoreChat(prKey: string): void {
    const state = this.state(prKey);
    state.messages.unshift(...state.activeChat.splice(0));
  }

  /** Hold chat after a failed prerequisite until the user retries it. */
  pauseChat(prKey: string): void {
    this.restoreChat(prKey);
    this.state(prKey).chatPaused = true;
  }

  retryChat(prKey: string): boolean {
    const state = this.state(prKey);
    if (!state.chatPaused) return false;
    state.chatPaused = false;
    state.paused = false;
    this.pump(prKey);
    return true;
  }

  /** Transfer stopped follow-up notes to the store while retaining the job's queue priority. */
  pause(prKey: string, save?: (followUp?: FollowUpWork) => void, stopping = true): void {
    const state = this.state(prKey);
    const active = !state.stopping && state.running?.kind === "followUp" ? state.running : undefined;
    const followUp =
      active || state.followUpPending
        ? {
            activity: [...(active?.activity ?? []), ...state.activity],
            newRevision: !!active?.newRevision || state.newRevision,
          }
        : undefined;
    save?.(followUp);
    if (followUp) {
      state.followUpPending = true;
      state.newRevision = followUp.newRevision;
      state.activity = save ? [] : followUp.activity;
    }
    state.paused = true;
    state.stopping ||= stopping && !!state.running;
  }

  resume(prKey: string): void {
    const state = this.states.get(prKey);
    if (!state?.paused) return;
    state.paused = false;
    this.pump(prKey);
  }

  requestReviewerSelection(prKey: string, requestId: number): void {
    const state = this.state(prKey);
    const running = state.running;
    if (!state.stopping && running?.kind === "reviewerSelection" && running.requestId === requestId) return;
    state.reviewerSelectionRequest = requestId;
    this.pump(prKey);
  }

  /** Queues a coding agent's response to an issue on the PR's main conversation. */
  requestIssueResponse(prKey: string, responseId: number): void {
    this.state(prKey).issueResponses.add(responseId);
    this.pump(prKey);
  }

  /** Queues a previously approved reviewer request on the PR's main conversation. */
  requestReviewers(prKey: string, requestId: number): void {
    this.state(prKey).reviewerRequests.add(requestId);
    this.pump(prKey);
  }

  /**
   * Reports a PR's agent activity.
   *
   * @param prKey PR key.
   * @returns Running/pending/queued state; idle for unknown PRs.
   */
  activity(prKey: string): AgentActivity {
    const state: PrQueueState | undefined = this.states.get(prKey);
    return {
      running: !!state?.running,
      pendingFollowUp: state?.followUpPending ?? false,
      queuedMessageIds: state?.messages.map((message) => message.id) ?? [],
      ...(state?.paused && { paused: true }),
      ...(state?.stopping && { stopping: true }),
    };
  }

  /**
   * Reports whether a PR has a running turn or any scheduled work, including a pending first look.
   *
   * @param prKey PR key.
   * @returns True when a turn is running or queued.
   */
  hasWork(prKey: string): boolean {
    const state: PrQueueState | undefined = this.states.get(prKey);
    return state !== undefined && (!!state.running || this.hasWorkPending(state));
  }

  hasFirstLook(prKey: string): boolean {
    const state = this.states.get(prKey);
    return !!state?.firstLookPending || state?.running?.kind === "firstLook";
  }

  /**
   * Lists PR keys with any agent activity.
   *
   * @returns Keys whose state is running, pending, or queued.
   */
  activeKeys(): string[] {
    return [...this.states.keys()].filter(
      (key: string) => this.hasWork(key) || this.states.get(key)?.chatPaused || this.states.get(key)?.paused,
    );
  }

  /**
   * Resolves once the PR has no running or pending work.
   *
   * @param prKey PR key.
   * @returns Promise resolved when idle.
   */
  whenIdle(prKey: string): Promise<void> {
    const state: PrQueueState = this.state(prKey);
    if (!state.running && (state.paused || !this.hasWorkPending(state))) return Promise.resolve();
    return new Promise((resolve) => state.idleWaiters.push(resolve));
  }

  private hasWorkPending(state: PrQueueState): boolean {
    return (
      state.firstLookPending ||
      (!state.chatPaused && state.messages.length > 0) ||
      state.reviewerSelectionRequest !== undefined ||
      state.issueResponses.size > 0 ||
      state.reviewerRequests.size > 0 ||
      state.followUpPending
    );
  }

  private takeJob(state: PrQueueState): TurnJob | undefined {
    if (state.firstLookPending) {
      state.firstLookPending = false;
      return { kind: "firstLook" };
    }
    if (!state.chatPaused && state.messages.length > 0 && !state.newRevision) {
      state.activeChat = state.messages.splice(0);
      return { kind: "chat", messages: state.activeChat.map((message) => message.body) };
    }
    if (state.followUpPending) {
      const newRevision = state.newRevision;
      state.followUpPending = false;
      state.newRevision = false;
      return { kind: "followUp", activity: state.activity.splice(0), newRevision };
    }
    const responseId = state.issueResponses.values().next().value;
    if (responseId !== undefined) {
      state.issueResponses.delete(responseId);
      return { kind: "issueResponse", responseId };
    }
    if (state.reviewerSelectionRequest !== undefined) {
      const requestId = state.reviewerSelectionRequest;
      state.reviewerSelectionRequest = undefined;
      return { kind: "reviewerSelection", requestId };
    }
    const requestId = state.reviewerRequests.values().next().value;
    if (requestId !== undefined) {
      state.reviewerRequests.delete(requestId);
      return { kind: "reviewers", requestId };
    }
    return undefined;
  }

  private pump(prKey: string): void {
    const state: PrQueueState = this.state(prKey);
    if (state.running) {
      this.onChange(prKey);
      return;
    }
    const job: TurnJob | undefined = state.paused ? undefined : this.takeJob(state);
    if (!job) {
      for (const resolve of state.idleWaiters.splice(0)) resolve();
      this.onChange(prKey);
      return;
    }
    state.running = job;
    this.onChange(prKey);
    const detail: string =
      job.kind === "chat" && job.messages.length > 1 ? ` (${job.messages.length} messages)` : "";
    log.info("agent", `${prKey} ${JOB_NAMES[job.kind]} turn started${detail}`);
    void this.run(prKey, job)
      .catch((error: unknown) => log.error("agent", `${prKey} turn crashed`, error))
      .finally(() => {
        state.activeChat = [];
        state.stopping = false;
        state.running = undefined;
        this.pump(prKey);
      });
  }
}
