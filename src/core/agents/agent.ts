// The interface through which the app runs any agent platform. Nothing here may be specific to one.

import type { AgentPlatform, ConversationMessage, ToolCallDetails } from "../../shared/types";
import type { AgentTurnSettings } from "../config";

/** Nobody answered a permission request. The message is passed on to the agent. */
export class PermissionTimeoutError extends Error {
  constructor(
    message: string = "ReviewBuddy denied the permission request because no user response arrived before the timeout. Do not retry.",
  ) {
    super(message);
  }
}

export const USER_STOPPED_TURN = new Error("Stopped by user.");

export type ChatDelivery = "pending" | "dispatching" | "accepted";

export class ReviewThreadBusyError extends Error {}

export class ReviewStopTimeoutError extends Error {
  constructor(agent: string = "The agent") {
    super(`${agent} did not confirm that the stopped turn ended.`);
  }
}

/** A tool offered to the agent, which each adapter translates for its platform. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: object;
}

/** Conversation context handed to an agent for one turn. */
export interface AgentConversation {
  /** PR key the conversation is about. */
  prKey: string;
  /** Agent-side thread id from a previous turn, or empty to start a new thread. */
  threadId: string;
  /** Associates an unconfirmed first thread with this PR's main conversation. */
  mainConversation?: boolean;
  /** Full stored backscroll, oldest first, for agents that do not keep their own history. */
  history: ConversationMessage[];
  signal?: AbortSignal;
  workingDirectory?: string;
  patchDirectories?: string[];
  skills?: { name: string; path: string }[];
  settings?: AgentTurnSettings;
  /** Dispatch can be uncertain until the agent accepts or explicitly rejects the prompt. */
  onChatDelivery?: (delivery: ChatDelivery) => void;
  onThread?: (threadId: string) => void;
  beforeResumeThread?: (threadId: string) => Promise<void>;
  onTool?: (description: string, call?: AgentToolCall) => void;
  onReadApproval?: (
    signal: AbortSignal,
    paths: string[],
    reason: string,
    nativeThreadId?: string,
  ) => Promise<void>;
  /** Asks the user about a tool call that the platform's own rules leave undecided. */
  onToolApproval?: (signal: AbortSignal, tool: string, detail: string) => Promise<void>;
  reviewerNames?: string[];
  tools?: { specs: ToolSpec[]; call: (name: string, args: unknown) => Promise<unknown> };
  onReasoning?: (summary: string) => void;
  onNativeReviewer?: (event: NativeReviewerEvent) => void;
  model?: string;
  reasoning?: string;
}

export interface AgentToolCall extends ToolCallDetails {
  id: string;
  disconnected?: boolean;
}

/** A confirmed reason a stored agent conversation cannot be resumed. */
export class ReviewThreadResumeError extends Error {
  constructor(
    readonly reason: "missing" | "archived",
    readonly threadId: string,
    agent: string = "agent's",
    /** What the user can do about it, as a sentence, when there is something. */
    readonly recovery: string = "",
  ) {
    super(`The ${agent} conversation is ${reason}.`);
  }
}

/** An observed event from a subagent the platform started itself. */
export interface NativeReviewerEvent {
  threadId: string;
  name?: string;
  status?: "Running" | "Idle" | "Complete" | "Failed" | "Interrupted" | "Stopped";
  text?: string;
  reasoningSummary?: string;
  tool?: string;
  toolCall?: AgentToolCall;
}

/** Result of one agent turn. */
export interface AgentReply {
  /** Markdown reply; may contain `reviewbuddy-*` directive blocks. */
  text: string;
  /** Agent-side thread id to reuse on the next turn; empty when the agent keeps no thread. */
  threadId: string;
}

/** An agent that can take one conversational turn. */
export interface ReviewAgent {
  /** Short display name, e.g. "Codex". */
  readonly name: string;
  /** Platform its threads belong to. `unknown` when none could be chosen. */
  readonly platform: AgentPlatform | "unknown";
  /** Where the platform finds a checkout's own skills, when it loads them. */
  readonly checkoutSkills?: string;
  /** How the platform's prompts mention a skill. The default is `/name`. */
  mentionSkill?(name: string): string;
  close?(): void;
  setThreadArchived?(threadId: string, archived: boolean): Promise<void>;
  /** Permanently removes a thread; succeeds when it is already gone. */
  deleteThread?(threadId: string): Promise<void>;
  listSkills?(refresh: boolean): Promise<Map<string, string | null>>;
  summarizeChat?(message: string, signal: AbortSignal): Promise<string>;
  /**
   * Runs one turn.
   *
   * @param conversation Conversation context.
   * @param prompt Full prompt for this turn (skill instructions plus PR context or user text).
   * @returns The agent's reply.
   * @throws Error when the agent cannot run (e.g. missing credentials); callers report it.
   */
  runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply>;
}
