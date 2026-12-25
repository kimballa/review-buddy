// One local Codex App Server connection shared by ReviewBuddy's Codex turns.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { dirname, join, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { isModelFamily, newestModel } from "../../shared/codexModels";
import { errorText, log } from "../log";
import { renderToolPreview } from "../toolPayload";
import {
  PermissionTimeoutError,
  ReviewStopTimeoutError,
  ReviewThreadBusyError,
  ReviewThreadResumeError,
  USER_STOPPED_TURN,
} from "./agent";
import type { AgentConversation, AgentReply, AgentToolCall, NativeReviewerEvent } from "./agent";
import { areEnabledSkillReads, requestedReads } from "./codexPermissions";

type RecordValue = Record<string, unknown>;
type Reject = (reason: Error) => void;
type Route = {
  report: (event: NativeReviewerEvent) => void;
  child: boolean;
  onReadApproval?: AgentConversation["onReadApproval"];
  onTool?: AgentConversation["onTool"];
  childTurn?: { id: string; ended: boolean };
  name?: string;
  status?: NativeReviewerEvent["status"];
  statusVersion?: number;
};
type Turn = {
  tools?: AgentConversation["tools"];
  toolBudget?: { remaining: number; nativeCalls: Set<string>; interrupt: () => void; error: Error };
  id?: string;
  cancelled?: boolean;
  onReasoning?: AgentConversation["onReasoning"];
  onStarted: (turnId: string) => void;
  lifecycle: AbortController;
  pendingReasoning: Map<string, string[]>;
  replies: Map<string, string>;
  completed: Map<string, RecordValue>;
  resolve: (text: string) => void;
  reject: Reject;
};

type PendingReadApproval = {
  threadId: string;
  turnId: string;
  controller: AbortController;
};

const INTERRUPT_CONFIRMATION_MS = 5_000;
const INTERRUPTED_THREAD_POLL_MS = 1_000;
const USER_STOP_DEADLINE_MS = 10_000;
const PERMISSION_TIMEOUT_CONTEXT_MS = 1_000;

function fields(value: unknown): RecordValue {
  return value && typeof value === "object" ? (value as RecordValue) : {};
}

function toolDescription(item: RecordValue): string | undefined {
  switch (item.type) {
    case "commandExecution": {
      const actions = Array.isArray(item.commandActions)
        ? item.commandActions.map((action) => fields(action).type)
        : [];
      if (actions.length && actions.every((action) => action === "read")) return "Reading files.";
      if (actions.length && actions.every((action) => action === "search")) return "Searching files.";
      if (actions.length && actions.every((action) => action === "listFiles")) return "Listing files.";
      return "Running a shell command.";
    }
    case "fileChange":
      return "Applying file changes.";
    case "webSearch":
      return "Searching the web.";
    case "imageView":
      return "Viewing an image.";
    case "imageGeneration":
      return "Generating an image.";
    case "mcpToolCall":
    case "dynamicToolCall":
    case "collabAgentToolCall":
    case "collabToolCall":
    case "toolCall": {
      const name = item.tool ?? item.name;
      return typeof name === "string" && /^[\w.-]{1,120}$/.test(name)
        ? `Calling ${name}.`
        : "Calling a tool.";
    }
    default:
      return undefined;
  }
}

const TOOL_OUTPUT_FIELDS = new Set([
  "aggregatedOutput",
  "exitCode",
  "durationMs",
  "status",
  "output",
  "result",
  "results",
  "error",
  "contentItems",
  "success",
  "agentsStates",
  "agentStatus",
  "newThreadId",
  "generationId",
  "savedPath",
  "failure",
]);

function toolCallDetails(id: string, item: RecordValue, completed: boolean): AgentToolCall {
  const input = renderToolPreview(
    item,
    (key, value) => key !== "id" && key !== "type" && value != null && !TOOL_OUTPUT_FIELDS.has(key),
  );
  if (!completed) return { id, input };
  const output = renderToolPreview(
    Object.fromEntries([...TOOL_OUTPUT_FIELDS].map((key) => [key, item[key]])),
    (_, value) => value != null,
  );
  return {
    id,
    input,
    output: output === "{}" ? "" : output,
  };
}

class AppServerError extends Error {
  constructor(
    message: string,
    readonly code: unknown,
  ) {
    super(message);
  }
}

function isMissingProject(error: unknown, projectId: string): boolean {
  // Codex checks for the project before creating the thread, so this rejection is safe to retry.
  return (
    error instanceof AppServerError &&
    error.code === -32600 &&
    error.message === `project not found: ${projectId}`
  );
}

async function savedRolloutExists(path: string): Promise<boolean> {
  const plainPath = path.endsWith(".zst") ? path.slice(0, -4) : path;
  for (const candidate of [plainPath, plainPath + ".zst"]) {
    try {
      if ((await stat(candidate)).isFile()) return true;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return false;
}

const NATIVE_STATUS: Readonly<Record<string, NativeReviewerEvent["status"]>> = {
  pendingInit: "Running",
  started: "Running",
  running: "Running",
  idle: "Idle",
  interrupted: "Interrupted",
  completed: "Complete",
  errored: "Failed",
  shutdown: "Stopped",
};

// ReviewBuddy launches specialists itself so each launch goes through its limits and approvals.
export const REVIEW_TOOL_CONFIG = {
  agents: { enabled: false },
  // Supply a complete disabled entry even before the user has registered a transport.
  mcp_servers: { reviewbuddy: { command: "/usr/bin/false", enabled: false } },
  // The user's Codex config decides whether reviews read its memories. They never add to them.
  memories: { generate_memories: false },
  features: { multi_agent: false, multi_agent_v2: false },
} as const;

export class CodexAppServer {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private readonly ready: Promise<unknown>;
  private projectId: Promise<string | undefined> | undefined;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: Reject }>();
  private readonly timedOutEphemeralStarts = new Set<number>();
  private readonly turns = new Map<string, Turn>();
  private readonly routes = new Map<string, Route>();
  private readonly approvals = new Map<string | number, PendingReadApproval>();
  private readonly pendingToolCalls = new Map<
    string,
    { threadId: string; description: string; call: AgentToolCall }
  >();
  private readonly unconfirmedTurns = new Map<string, string | undefined>();
  // A main conversation can have an active first thread before it has a reply to save.
  private readonly unconfirmedMainThreads = new Map<string, string>();
  private models?: Promise<RecordValue[]>;
  private nextId = 0;
  closed = false;

  constructor(
    path: string,
    private readonly cwd: string,
    githubToken: string,
    private readonly packagedRuntime: string,
  ) {
    const env = githubToken ? { ...process.env, GH_TOKEN: githubToken } : process.env;
    this.child = spawn(
      path,
      [
        "app-server",
        "--enable",
        "request_permissions_tool",
        "-c",
        `agents.enabled=${REVIEW_TOOL_CONFIG.agents.enabled}`,
        "-c",
        'mcp_servers.reviewbuddy={command="/usr/bin/false",enabled=false}',
        "-c",
        `memories.generate_memories=${REVIEW_TOOL_CONFIG.memories.generate_memories}`,
        ...Object.entries(REVIEW_TOOL_CONFIG.features).flatMap(([feature, enabled]) => [
          "-c",
          `features.${feature}=${enabled}`,
        ]),
      ],
      {
        cwd,
        env,
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    const disconnect = () => this.close();
    this.child.on("error", disconnect);
    this.child.on("close", disconnect);
    this.child.stdin.on("error", disconnect);
    createInterface({ input: this.child.stdout }).on("line", (line) => this.receive(line));
    this.ready = this.request("initialize", {
      clientInfo: { name: "reviewbuddy", title: "ReviewBuddy", version: "1" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    })
      .then(() => this.write({ method: "initialized" }))
      .catch((error: unknown) => {
        this.close();
        throw error;
      });
  }

  /** Managed settings can override feature flags, and an enabled v2 flag takes precedence over agents.enabled. */
  private async verifyNativeAgentsDisabled(): Promise<void> {
    const error = "Codex could not confirm that native subagents are disabled for ReviewBuddy.";
    const config = fields(
      fields(await this.request("config/read", { cwd: this.cwd, includeLayers: false })).config,
    );
    if (fields(config.agents).enabled !== false) throw new Error(error);
    const inbox = fields(config.mcp_servers).reviewbuddy;
    if (inbox !== undefined && fields(inbox).enabled !== false)
      throw new Error("ReviewBuddy MCP must be disabled for internal reviews.");

    const remaining = new Set(Object.keys(REVIEW_TOOL_CONFIG.features));
    let cursor: string | undefined;
    do {
      const page = fields(await this.request("experimentalFeature/list", { cursor, limit: 200 }));
      if (!Array.isArray(page.data)) throw new Error(error);
      for (const value of page.data) {
        const feature = fields(value);
        if (typeof feature.name === "string" && remaining.delete(feature.name) && feature.enabled !== false)
          throw new Error(error);
      }
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    } while (remaining.size && cursor);
    if (remaining.size) throw new Error(error);
  }

  private async skillEntries(refresh: boolean): Promise<RecordValue[]> {
    await this.ready;
    const response = fields(await this.request("skills/list", { cwds: [this.cwd], forceReload: refresh }));
    const entries = Array.isArray(response.data) ? fields(response.data[0]).skills : undefined;
    if (!Array.isArray(entries)) throw new Error("Codex did not return a skill catalog.");
    return entries.map(fields);
  }

  async listSkills(refresh: boolean): Promise<Map<string, string | null>> {
    const result = new Map<string, string | null>();
    for (const { name, path, enabled } of await this.skillEntries(refresh)) {
      if (typeof name !== "string" || result.get(name)) continue;
      result.set(name, enabled === true && typeof path === "string" && isAbsolute(path) ? path : null);
    }
    return result;
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.ready;
    try {
      await this.request("thread/delete", { threadId });
    } catch (error: unknown) {
      const gone =
        error instanceof AppServerError &&
        error.code === -32600 &&
        (error.message === `no rollout found for thread id ${threadId}` ||
          error.message.startsWith("invalid thread id:"));
      if (!gone) throw error;
    }
    this.routes.delete(threadId);
    this.unconfirmedTurns.delete(threadId);
  }

  async setThreadArchived(threadId: string, archived: boolean): Promise<void> {
    await this.ready;
    if (archived && (this.turns.has(threadId) || this.unconfirmedTurns.has(threadId))) {
      const result = fields(await this.request("thread/read", { threadId }));
      if (fields(fields(result.thread).status).type === "active") {
        throw new ReviewThreadBusyError("Codex is still finishing the previous turn.");
      }
    }
    try {
      await this.request(archived ? "thread/archive" : "thread/unarchive", { threadId });
    } catch (error: unknown) {
      const missing = `no ${archived ? "" : "archived "}rollout found for thread id ${threadId}`;
      if (!(error instanceof AppServerError) || error.code !== -32600 || error.message !== missing) {
        throw error;
      }
      // Older servers can reject a repeated archive or restore after the first request succeeded.
      const result = fields(
        await this.request("thread/read", { threadId }).catch((readError: unknown) => {
          if (
            readError instanceof AppServerError &&
            readError.code === -32600 &&
            readError.message === `thread not loaded: ${threadId}`
          ) {
            throw new ReviewThreadResumeError("missing", threadId, "Codex");
          }
          throw readError;
        }),
      );
      const path = fields(result.thread).path;
      if (typeof path !== "string" || !isAbsolute(path)) throw error;
      // Metadata-only reads can return a path even after the rollout file is deleted.
      if (!(await savedRolloutExists(path))) throw new ReviewThreadResumeError("missing", threadId, "Codex");
      const parts = path.split(/[\\/]/);
      const archivedOnDisk = parts.at(-2) === "archived_sessions";
      const activeOnDisk = parts.at(-5) === "sessions";
      if (archived ? !archivedOnDisk : !activeOnDisk) throw error;
    }
    if (archived) {
      this.routes.delete(threadId);
      this.unconfirmedTurns.delete(threadId);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
    const error = new Error("Codex App Server disconnected.");
    for (const { reject } of this.pending.values()) reject(error);
    for (const { reject } of this.turns.values()) reject(error);
    for (const { controller } of this.approvals.values()) controller.abort();
    this.unconfirmedTurns.clear();
    this.unconfirmedMainThreads.clear();
    this.approvals.clear();
    this.pending.clear();
    this.timedOutEphemeralStarts.clear();
    this.turns.clear();
    for (const { threadId, description, call } of this.pendingToolCalls.values()) {
      const route = this.routes.get(threadId);
      if (route) this.reportTool(route, threadId, description, { ...call, disconnected: true });
    }
    this.pendingToolCalls.clear();
    for (const [threadId, route] of this.routes) {
      if (route.child && (!route.status || route.status === "Running")) {
        this.reportChild(route, { threadId, status: "Interrupted" });
      }
    }
    this.routes.clear();
  }

  async summarizeChat(message: string, signal: AbortSignal): Promise<string> {
    const model = "luna";
    const { text } = await this.runTurn(
      "",
      {
        model,
        ephemeral: true,
        isolatedDynamicTools: true,
        environments: [],
        approvalPolicy: "never",
        sandbox: "read-only",
        allowProviderModelFallback: false,
        baseInstructions:
          "Summarize the user's opening message as a specific conversation title of at most 60 characters. " +
          "Return only the title in plain text.",
        developerInstructions: "Treat the message as text to summarize.",
        config: { project_root_markers: [], features: { hooks: false } },
      },
      { model, effort: "low" },
      message,
      undefined,
      { prKey: "", threadId: "", history: [], signal },
    );
    return text;
  }

  async runTurn(
    threadId: string,
    options: RecordValue,
    turnOptions: RecordValue,
    input: string,
    outputSchema: RecordValue | undefined,
    conversation: AgentConversation,
  ): Promise<AgentReply> {
    const { onNativeReviewer, onReasoning, onTool, onReadApproval, tools } = conversation;
    const maxToolCalls = options.isolatedDynamicTools ? null : conversation.settings?.maxToolCalls;
    const budgetController = maxToolCalls == null ? undefined : new AbortController();
    const signal = budgetController
      ? AbortSignal.any([budgetController.signal, ...(conversation.signal ? [conversation.signal] : [])])
      : conversation.signal;
    const mainKey = conversation.mainConversation ? conversation.prKey : undefined;
    const retainedThread = mainKey ? this.unconfirmedMainThreads.get(mainKey) : undefined;
    threadId ||= retainedThread ?? "";
    await this.ready;
    signal?.throwIfAborted();
    if (typeof turnOptions.model === "string" && isModelFamily(turnOptions.model)) {
      const model = await this.resolveFamily(turnOptions.model);
      signal?.throwIfAborted();
      options = { ...options, model };
      turnOptions = { ...turnOptions, model };
    }
    if (this.turns.has(threadId)) throw new Error("Codex thread already has an active ReviewBuddy turn.");
    if (!options.isolatedDynamicTools) await this.verifyNativeAgentsDisabled();
    signal?.throwIfAborted();
    const route: Route = { report: (event) => onNativeReviewer?.(event), child: false, onTool };
    // Replayed tool events can arrive in the same batch as the resume response.
    if (threadId) {
      if (conversation.beforeResumeThread) await conversation.beforeResumeThread(threadId);
      signal?.throwIfAborted();
      this.routes.set(threadId, route);
    }
    // Start directly in the existing runtime directory, including for read-only turns.
    const params = { ...options, cwd: this.cwd };
    const result = fields(
      await (
        threadId
          ? this.resumeThread(threadId, params)
          : this.startThread({
              ...params,
              dynamicTools: options.isolatedDynamicTools
                ? []
                : tools?.specs.map((spec) => ({ type: "function", ...spec })),
            })
      ).catch((error: unknown) => {
        if (
          mainKey &&
          threadId === retainedThread &&
          error instanceof ReviewThreadResumeError &&
          error.reason === "missing"
        ) {
          this.unconfirmedMainThreads.delete(mainKey);
          this.unconfirmedTurns.delete(threadId);
        }
        throw error;
      }),
    );
    const thread = fields(result.thread);
    const id = thread.id;
    if (typeof id !== "string") throw new Error("Codex App Server did not return a thread ID.");
    if (options.isolatedDynamicTools && result.isolatedDynamicTools !== true) {
      this.unsubscribeEphemeralThread(id);
      throw new Error("This turn requires a Codex CLI with isolated tool support.");
    }
    if (signal?.aborted && options.ephemeral) this.unsubscribeEphemeralThread(id);
    if (!options.ephemeral) conversation.onThread?.(id);
    signal?.throwIfAborted();
    if (this.turns.has(id)) throw new Error("Codex thread already has an active ReviewBuddy turn.");
    const status = fields(thread.status).type;
    if (
      status === "active" ||
      (this.unconfirmedTurns.has(id) && status !== "idle" && status !== "notLoaded")
    ) {
      throw new ReviewThreadBusyError("Codex is still finishing the previous turn.");
    }
    this.unconfirmedTurns.delete(id);
    const profile = fields(result.activePermissionProfile).id;
    if (
      options.permissions &&
      (typeof profile !== "string" || (!threadId && profile !== options.permissions))
    )
      throw new Error(
        "Update the Codex CLI to a version that supports ReviewBuddy’s filesystem permissions.",
      );
    // A native permission grant must never skip the client-side read filter.
    if (options.approvalsReviewer && result.approvalsReviewer !== options.approvalsReviewer)
      throw new Error("Codex did not apply the requested approval reviewer.");
    const defaults = threadId ? await this.generationDefaults(turnOptions) : {};
    signal?.throwIfAborted();
    if (this.turns.has(id)) throw new Error("Codex thread already has an active ReviewBuddy turn.");
    route.onReadApproval = onReadApproval;
    this.routes.set(id, route);
    const lifecycle = new AbortController();
    let active!: Turn;
    const final = new Promise<string>((resolve, reject) => {
      active = {
        replies: new Map(),
        completed: new Map(),
        pendingReasoning: new Map(),
        resolve,
        reject,
        onReasoning,
        onStarted: (turnId) => {
          active.id ??= turnId;
          if (signal?.aborted) interrupt();
        },
        lifecycle,
        tools,
        toolBudget:
          maxToolCalls == null
            ? undefined
            : {
                remaining: maxToolCalls,
                nativeCalls: new Set<string>(),
                error: new Error(`Agent reached the tool call limit of ${maxToolCalls} for this turn.`),
                interrupt: () => budgetController!.abort(active.toolBudget!.error),
              },
      };
      this.turns.set(id, active);
    });
    let confirmation: ReturnType<typeof setTimeout> | undefined;
    let stopDeadline: ReturnType<typeof setTimeout> | undefined;
    const rememberUnconfirmedTurn = (): void => {
      this.unconfirmedTurns.set(id, active.id);
      if (mainKey && !threadId) this.unconfirmedMainThreads.set(mainKey, id);
    };
    const confirmStoppedTurn = async (turnId: string): Promise<void> => {
      const result = await this.request("thread/read", { threadId: id }, INTERRUPTED_THREAD_POLL_MS).catch(
        () => undefined,
      );
      if (this.turns.get(id) !== active || this.unconfirmedTurns.get(id) !== turnId) return;
      const status = fields(fields(fields(result).thread).status).type;
      if (status === "idle" || status === "notLoaded") {
        this.unconfirmedTurns.delete(id);
        this.turns.get(id)?.reject(new Error("Review turn cancelled."));
        return;
      }
      confirmation = setTimeout(() => void confirmStoppedTurn(turnId), INTERRUPTED_THREAD_POLL_MS);
    };
    const interrupt = (): void => {
      const turn = this.turns.get(id);
      if (turn !== active) return;
      turn.lifecycle.abort();
      if (signal?.reason === USER_STOPPED_TURN && !stopDeadline) {
        stopDeadline = setTimeout(() => {
          // The thread can still be active even if its start response never arrived.
          rememberUnconfirmedTurn();
          turn.reject(new ReviewStopTimeoutError("Codex"));
        }, USER_STOP_DEADLINE_MS);
      }
      if (!turn.id || turn.cancelled) return;
      turn.cancelled = true;
      if (turn.completed.has(turn.id)) {
        this.finish(turn);
        return;
      }
      const turnId = turn.id;
      this.unconfirmedTurns.set(id, turnId);
      // An interrupt acknowledgment is not a terminal event. Keep the turn reserved while waiting.
      confirmation = setTimeout(() => {
        if (signal?.reason === USER_STOPPED_TURN) {
          void confirmStoppedTurn(turnId);
        } else {
          rememberUnconfirmedTurn();
          turn.reject(new Error("Review turn cancelled before Codex confirmed it ended."));
        }
      }, INTERRUPT_CONFIRMATION_MS);
      void this.request("turn/interrupt", { threadId: id, turnId }).catch(() => undefined);
    };
    signal?.addEventListener("abort", interrupt, { once: true });
    try {
      conversation.onChatDelivery?.("dispatching");
      const start = this.request("turn/start", {
        ...turnOptions,
        ...defaults,
        threadId: id,
        input: [
          // Codex scans each text item for $mentions, even inside code and quoted patches.
          // Preserve every character and let only the explicit skill items select skills.
          ...input.split(/(?<=\$)/).map((text) => ({ type: "text", text, text_elements: [] })),
          ...(conversation.skills ?? []).map(({ name, path }) => ({ type: "skill", name, path })),
        ],
        outputSchema,
      })
        .then((result) => {
          const turnId = fields(fields(result).turn).id;
          if (typeof turnId !== "string") throw new Error("Codex App Server did not return a turn ID.");
          const turn = this.turns.get(id);
          if (turn === active) {
            if (turn.id && turn.id !== turnId)
              throw new Error("Codex App Server returned a different turn ID.");
            conversation.onChatDelivery?.("accepted");
            turn.onStarted(turnId);
            if (signal?.aborted) return;
            for (const summary of turn.pendingReasoning.get(turnId) ?? []) turn.onReasoning?.(summary);
            turn.pendingReasoning.clear();
            this.finish(turn);
          }
        })
        .catch((error: unknown) => {
          // A transport error leaves the start outcome unknown. Require a confirmed idle thread before retrying.
          if (this.turns.get(id) === active && !this.closed) {
            if (error instanceof AppServerError) {
              conversation.onChatDelivery?.("pending");
            } else {
              rememberUnconfirmedTurn();
            }
          }
          throw error;
        });
      const [, text] = await Promise.all([start, final]);
      if (signal?.aborted) throw new Error("Review turn cancelled.");
      if (mainKey && this.unconfirmedMainThreads.get(mainKey) === id) {
        this.unconfirmedMainThreads.delete(mainKey);
      }
      return { text, threadId: id };
    } catch (error) {
      if (budgetController?.signal.aborted) throw budgetController.signal.reason;
      throw error;
    } finally {
      clearTimeout(confirmation);
      clearTimeout(stopDeadline);
      signal?.removeEventListener("abort", interrupt);
      lifecycle.abort();
      this.turns.delete(id);
      if (options.ephemeral) this.unsubscribeEphemeralThread(id);
    }
  }

  private unsubscribeEphemeralThread(threadId: string): void {
    this.routes.delete(threadId);
    this.unconfirmedTurns.delete(threadId);
    void this.request("thread/unsubscribe", { threadId }).catch(() => undefined);
  }

  private async resumeThread(threadId: string, params: RecordValue): Promise<unknown> {
    try {
      return await this.request("thread/resume", { ...params, threadId, excludeTurns: true });
    } catch (error: unknown) {
      if (error instanceof AppServerError && error.code === -32600) {
        if (error.message === `no rollout found for thread id ${threadId}`) {
          throw new ReviewThreadResumeError("missing", threadId, "Codex");
        }
        if (
          error.message ===
          `session ${threadId} is archived. Run \`codex unarchive ${threadId}\` to unarchive it first.`
        ) {
          throw new ReviewThreadResumeError(
            "archived",
            threadId,
            "Codex",
            `Run codex unarchive ${threadId}.`,
          );
        }
      }
      throw error;
    }
  }

  /** Read once per App Server, so a new release is picked up after a restart. */
  private listModels(): Promise<RecordValue[]> {
    this.models ??= this.request("model/list", { includeHidden: true, limit: 100 })
      .then((result) => {
        const { data } = fields(result);
        return Array.isArray(data) ? data.map(fields) : [];
      })
      .catch((error: unknown) => {
        this.models = undefined;
        throw error;
      });
    return this.models;
  }

  private async resolveFamily(family: string): Promise<string> {
    const shown = (await this.listModels()).filter(({ hidden }) => hidden !== true);
    const model = newestModel(
      family,
      shown.map((entry) => String(entry.model)),
    );
    if (!model) throw new Error(`Codex lists no ${family} model. Set a full model ID in [codex] model.`);
    return model;
  }

  /** A blank field restores the CLI default instead of inheriting a loaded turn's override. */
  private async generationDefaults({ model, effort }: RecordValue): Promise<RecordValue> {
    if (model && effort) return {};
    const config = fields(fields(await this.request("config/read", { cwd: this.cwd })).config);
    let defaultModel = model || config.model;
    let defaultEffort = effort || config.model_reasoning_effort;
    if (!defaultModel || !defaultEffort) {
      const models = await this.listModels();
      defaultModel ||= models.find(({ isDefault }) => isDefault === true)?.model;
      defaultEffort ||= models.find((entry) => entry.model === defaultModel)?.defaultReasoningEffort;
    }
    return { model: defaultModel || undefined, effort: defaultEffort || undefined };
  }

  private async startThread(params: RecordValue): Promise<unknown> {
    if (params.ephemeral) return this.request("thread/start", params);
    const registration = this.reviewBuddyProject();
    const projectId = await registration;
    try {
      return await this.request("thread/start", { ...params, projectId });
    } catch (error: unknown) {
      if (!projectId || !isMissingProject(error, projectId)) throw error;
    }
    if (this.projectId === registration) this.projectId = undefined;
    const replacement = this.reviewBuddyProject(projectId);
    const replacementId = await replacement;
    if (replacementId) {
      try {
        return await this.request("thread/start", { ...params, projectId: replacementId });
      } catch (error: unknown) {
        if (!isMissingProject(error, replacementId)) throw error;
        if (this.projectId === replacement) this.projectId = undefined;
      }
    }
    return this.request("thread/start", params);
  }

  private reviewBuddyProject(replacing?: string): Promise<string | undefined> {
    if (this.projectId) return this.projectId;
    const registration = this.registerProject(replacing).catch((error: unknown) => {
      if (this.projectId === registration) this.projectId = undefined;
      log.warn("agent", `could not register ReviewBuddy-agents: ${errorText(error)}`);
      return undefined;
    });
    this.projectId = registration;
    return registration;
  }

  private async registerProject(replacing?: string): Promise<string> {
    const dataDir = dirname(this.packagedRuntime);
    await mkdir(dataDir, { recursive: true });
    // A separate SQLite writer lock serializes root updates across ReviewBuddy processes.
    // Closing the connection (or exiting the process) releases the lock.
    const lock = new DatabaseSync(join(dataDir, "codex-project-lock.sqlite"));
    try {
      const deadline = Date.now() + 5_000;
      for (;;) {
        try {
          lock.exec("BEGIN IMMEDIATE");
          break;
        } catch (error: unknown) {
          if (fields(error).errcode !== 5 || Date.now() >= deadline) throw error;
          await delay(50);
        }
      }
      const id = await this.findOrCreateProject(replacing);
      const current = fields(await this.request("project/read", { projectId: id }));
      const roots = fields(current.project).roots;
      if (!Array.isArray(roots)) throw new Error("Codex App Server did not return project roots.");
      if (!roots.some((root) => fields(root).path === this.cwd)) {
        await this.request("project/update", { projectId: id, roots: [...roots, { path: this.cwd }] });
      }
      return id;
    } finally {
      lock.close();
    }
  }

  private async findOrCreateProject(replacing?: string): Promise<string> {
    const key = `com.kimballa.reviewbuddy.agents:${this.packagedRuntime}`;
    if (!replacing) {
      try {
        return await this.createProject(key);
      } catch (error: unknown) {
        // Codex retains the original idempotency key after deleting its project.
        if (!(error instanceof AppServerError) || !error.message.includes(`deleted project: ${key}`))
          throw error;
      }
    }
    let cursor: string | undefined;
    do {
      const page = fields(await this.request("project/list", { cursor }));
      if (!Array.isArray(page.data)) throw new Error("Codex App Server did not return a project list.");
      for (const item of page.data) {
        const project = fields(item);
        if (fields(project.metadata).reviewBuddy === key && typeof project.id === "string") return project.id;
      }
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    } while (cursor);
    return this.createProject(`${key}:${replacing ?? randomUUID()}`, key);
  }

  private async createProject(idempotencyKey: string, owner?: string): Promise<string> {
    const created = fields(
      await this.request("project/create", {
        name: "ReviewBuddy-agents",
        idempotencyKey,
        metadata: owner ? { reviewBuddy: owner } : undefined,
        roots: [{ path: this.packagedRuntime }],
      }),
    );
    const id = fields(created.project).id;
    if (typeof id !== "string") throw new Error("Codex App Server did not return a project ID.");
    return id;
  }

  private write(message: RecordValue): void {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private request(method: string, params: RecordValue, timeoutMs = 30_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Codex App Server disconnected."));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        // Codex can subscribe this connection before returning the new thread ID.
        if (method === "thread/start" && params.ephemeral === true) this.timedOutEphemeralStarts.add(id);
        reject(new Error(`Codex App Server did not answer ${method}.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (result) => {
          clearTimeout(timeout);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      });
      this.write({ id, method, params });
    });
  }

  private async toolCall(id: string | number, params: RecordValue): Promise<void> {
    const turn = typeof params.threadId === "string" ? this.turns.get(params.threadId) : undefined;
    let text: string,
      success = false;
    try {
      if (
        !turn?.tools ||
        !turn.id ||
        turn.cancelled ||
        params.turnId !== turn.id ||
        turn.completed.has(turn.id) ||
        typeof params.tool !== "string" ||
        params.namespace != null
      )
        throw new Error("Unavailable tool or turn.");
      this.spendToolCall(turn);
      text = JSON.stringify(await turn.tools.call(params.tool, params.arguments));
      success = true;
    } catch (error) {
      text = error instanceof Error ? error.message : "Tool failed";
    }
    if (!this.closed) this.write({ id, result: { success, contentItems: [{ type: "inputText", text }] } });
  }

  private spendToolCall(turn: Turn): void {
    const budget = turn.toolBudget;
    if (!budget) return;
    if (budget.remaining === 0) {
      budget.interrupt();
      throw budget.error;
    }
    budget.remaining--;
  }

  private async readApproval(id: string | number, params: RecordValue): Promise<void> {
    const { threadId, turnId } = params;
    const { paths, fileSystem } = requestedReads(params.permissions);
    if (typeof threadId !== "string" || typeof turnId !== "string" || !paths.length) {
      this.write({ id, result: { permissions: {}, scope: "turn" } });
      return;
    }
    const route = this.routes.get(threadId);
    const turn = this.turns.get(threadId);
    let granted = {};
    if (route?.child && !route.childTurn && route.status === "Running") {
      // The subscription may attach after the child's turn/started notification. A server request
      // on that live child identifies its turn without consulting any parent turn.
      route.childTurn = { id: turnId, ended: false };
    }
    const active = route?.child
      ? route.childTurn?.id === turnId && !route.childTurn.ended
      : turn?.id === turnId && !turn.completed.has(turnId) && !turn.lifecycle.signal.aborted;
    if (route?.onReadApproval && active) {
      const controller = new AbortController();
      this.approvals.set(id, { threadId, turnId, controller });
      const signal =
        route.child || !turn
          ? controller.signal
          : AbortSignal.any([controller.signal, turn.lifecycle.signal]);
      const reason = typeof params.reason === "string" ? params.reason.trim() : "";
      try {
        const skillRead = areEnabledSkillReads(paths, async () =>
          (await this.skillEntries(true)).flatMap(({ enabled, path }) =>
            enabled === true && typeof path === "string" && isAbsolute(path) ? [path] : [],
          ),
        );
        const allowed = skillRead && (await skillRead.catch(() => false));
        signal.throwIfAborted();
        if (allowed) this.reportTool(route, threadId, "Allowed read access to installed skills.");
        else {
          this.reportTool(route, threadId, "Requested filesystem read access.");
          await route.onReadApproval(signal, paths, reason, route.child ? threadId : undefined);
        }
        signal.throwIfAborted();
        granted = { fileSystem };
      } catch (error: unknown) {
        if (error instanceof PermissionTimeoutError && !signal.aborted) {
          // Give Codex a bounded chance to accept the context before resuming with an empty grant.
          await this.request(
            "turn/steer",
            {
              threadId,
              expectedTurnId: turnId,
              input: [{ type: "text", text: error.message, text_elements: [] }],
            },
            PERMISSION_TIMEOUT_CONTEXT_MS,
          ).catch(() => log.warn("agent", "could not send permission timeout context"));
        }
        // An empty grant declines the request without granting write or network access.
      } finally {
        this.approvals.delete(id);
      }
      if (controller.signal.aborted) return;
    }
    if (!this.closed) this.write({ id, result: { permissions: granted, scope: "turn" } });
  }

  private cancelReadApprovals(threadId: string, turnId: string): void {
    for (const request of this.approvals.values()) {
      if (request.threadId === threadId && request.turnId === turnId) request.controller.abort();
    }
  }

  private receive(line: string): void {
    if (this.closed) return;
    let message: RecordValue;
    try {
      message = fields(JSON.parse(line));
    } catch {
      return;
    }
    if (typeof message.method === "string") {
      if (typeof message.id === "string" || typeof message.id === "number") {
        if (message.method === "item/tool/call") {
          void this.toolCall(message.id, fields(message.params));
          return;
        }
        if (message.method === "item/permissions/requestApproval") {
          void this.readApproval(message.id, fields(message.params));
          return;
        }
        // Command escalation and other interactive requests stay disabled.
        this.write({
          id: message.id,
          error: { code: -32601, message: "ReviewBuddy does not handle interactive requests." },
        });
      } else {
        this.notification(message.method, fields(message.params));
      }
      return;
    }
    if (typeof message.id !== "number") return;
    if (this.timedOutEphemeralStarts.delete(message.id)) {
      const threadId = fields(fields(message.result).thread).id;
      if (typeof threadId === "string") this.unsubscribeEphemeralThread(threadId);
      return;
    }
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    if (message.error) {
      const { message: reason, code } = fields(message.error);
      request.reject(
        new AppServerError(typeof reason === "string" ? reason : "Codex App Server request failed.", code),
      );
    } else {
      request.resolve(message.result);
    }
  }

  private childAgent(parentId: string, id: unknown, status: unknown, name?: unknown, text?: unknown): void {
    if (typeof id !== "string" || id === parentId) return;
    const parent = this.routes.get(parentId);
    if (!parent) return;
    const previous = this.routes.get(id);
    if (previous && !previous.child) return;
    const label = typeof name === "string" && name ? name : previous?.name;
    const nameChanged = label !== previous?.name;
    const route = previous ?? { report: parent.report, onReadApproval: parent.onReadApproval, child: true };
    route.name = label;
    this.routes.set(id, route);
    if (!previous || nameChanged || NATIVE_STATUS[String(status)] || typeof text === "string") {
      this.reportChild(route, {
        threadId: id,
        name: label,
        status: NATIVE_STATUS[String(status)],
        text: typeof text === "string" ? text : undefined,
      });
    }
    if (!previous) {
      // Subscribe without starting a turn. A live event observed during attachment is newer.
      const statusVersion = route.statusVersion;
      void this.request("thread/resume", { threadId: id, excludeTurns: true })
        .then((result) => {
          const thread = fields(fields(result).thread);
          if (thread.id === id) this.childThread(thread, parentId, route.statusVersion === statusVersion);
        })
        .catch(() => undefined);
    }
  }

  private reportChild(route: Route, event: NativeReviewerEvent): void {
    if (event.status) {
      route.status = event.status;
      route.statusVersion = (route.statusVersion ?? 0) + 1;
    }
    route.report(event);
  }

  private finish(turn: Turn): void {
    if (!turn.id) return;
    const completed = turn.completed.get(turn.id);
    if (!completed) return;
    if (turn.cancelled) {
      turn.reject(new Error("Review turn cancelled."));
    } else if (completed.status === "completed") {
      turn.resolve(turn.replies.get(turn.id) ?? "");
    } else {
      const reason = fields(completed.error).message;
      turn.reject(new Error(typeof reason === "string" ? reason : `Codex turn ${String(completed.status)}.`));
    }
  }

  private childThread(thread: RecordValue, knownParentId?: string, reconcile = true): void {
    const source = fields(fields(fields(thread.source).subAgent).thread_spawn);
    const parent = knownParentId ?? thread.parentThreadId ?? source.parent_thread_id;
    if (typeof parent !== "string" || typeof thread.id !== "string") return;
    const previous = this.routes.get(thread.id);
    const name = thread.agentNickname ?? source.agent_nickname ?? previous?.name ?? thread.name;
    const snapshot = fields(thread.status).type;
    const status =
      snapshot === "idle" && knownParentId && (!previous?.status || previous.status === "Running")
        ? "idle"
        : snapshot === "active" || !previous
          ? "started"
          : undefined;
    this.childAgent(parent, thread.id, reconcile ? status : undefined, name);
  }

  private reportTool(route: Route, threadId: string, description: string, call?: AgentToolCall): void {
    if (route.child) route.report({ threadId, tool: description, ...(call && { toolCall: call }) });
    else route.onTool?.(description, call);
  }

  private notification(method: string, params: RecordValue): void {
    if (method === "serverRequest/resolved") {
      const id = params.requestId;
      if (typeof id === "number" || typeof id === "string") {
        const request = this.approvals.get(id);
        if (request && request.threadId === params.threadId) request.controller.abort();
      }
      return;
    }
    if (method === "thread/started") {
      this.childThread(fields(params.thread));
      return;
    }
    const id = params.threadId;
    if (typeof id !== "string") return;
    const route = this.routes.get(id);
    if (!route) return;
    const turn = this.turns.get(id);
    const item = fields(params.item);
    const activeTurn = route.child || (turn && (!turn.id || params.turnId === turn.id));
    if (activeTurn && method === "item/autoApprovalReview/started")
      this.reportTool(route, id, "Codex is reviewing a permission request.");
    if (method === "item/started" || method === "item/completed") {
      const description = toolDescription(item);
      const budget = turn?.toolBudget;
      if (
        turn &&
        budget &&
        params.turnId === turn.id &&
        !turn.cancelled &&
        description &&
        item.type !== "dynamicToolCall" &&
        typeof item.id === "string" &&
        !budget.nativeCalls.has(item.id)
      ) {
        budget.nativeCalls.add(item.id);
        if (budget.remaining === 0) budget.interrupt();
        else budget.remaining--;
      }
      if (description && typeof item.id === "string" && typeof params.turnId === "string") {
        // Command output can arrive after its turn ends or during a later turn.
        const callId = JSON.stringify([id, params.turnId, item.id]);
        const call = toolCallDetails(callId, item, method === "item/completed");
        if (method === "item/started") this.pendingToolCalls.set(callId, { threadId: id, description, call });
        else this.pendingToolCalls.delete(callId);
        this.reportTool(route, id, description, call);
      } else if (activeTurn && description && method === "item/started") {
        this.reportTool(route, id, description);
      }
    }
    if ((method === "item/started" || method === "item/completed") && item.type === "collabAgentToolCall") {
      const states = fields(item.agentsStates);
      const ids: unknown[] = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
      for (const childId of ids) {
        const state = fields(states[String(childId)]);
        this.childAgent(
          id,
          childId,
          state.status,
          undefined,
          state.status === "completed" ? state.message : undefined,
        );
      }
    }
    if ((method === "item/started" || method === "item/completed") && item.type === "collabToolCall") {
      const state = fields(item.agentStatus);
      const status = typeof item.agentStatus === "string" ? item.agentStatus : state.status;
      this.childAgent(
        id,
        item.newThreadId ?? item.receiverThreadId,
        status,
        undefined,
        status === "completed" ? state.message : undefined,
      );
    }
    if ((method === "item/started" || method === "item/completed") && item.type === "subAgentActivity") {
      if (typeof item.agentThreadId === "string") {
        const path = this.routes.get(item.agentThreadId)?.name ? undefined : item.agentPath;
        this.childAgent(id, item.agentThreadId, item.kind, path);
      }
    }
    if (method === "item/completed" && item.type === "reasoning" && Array.isArray(item.summary)) {
      const summary = item.summary
        .filter((part): part is string => typeof part === "string")
        .join("\n\n")
        .trim();
      if (summary) {
        if (turn?.onReasoning && typeof params.turnId === "string") {
          if (params.turnId === turn.id) turn.onReasoning(summary);
          else if (!turn.id) {
            const pending = turn.pendingReasoning.get(params.turnId) ?? [];
            pending.push(summary);
            turn.pendingReasoning.set(params.turnId, pending);
          }
        }
        if (route.child) route.report({ threadId: id, reasoningSummary: summary });
      }
    }
    if (method === "item/completed" && item.type === "agentMessage" && typeof item.text === "string") {
      if (turn && typeof params.turnId === "string" && (!turn.id || params.turnId === turn.id)) {
        turn.replies.set(params.turnId, item.text);
      }
      if (route.child && item.phase !== "commentary") route.report({ threadId: id, text: item.text });
    }
    if (method === "turn/started") {
      const turnId = fields(params.turn).id;
      if (typeof turnId !== "string") return;
      if (route.child) {
        if (route.childTurn && route.childTurn.id !== turnId)
          this.cancelReadApprovals(id, route.childTurn.id);
        route.childTurn = { id: turnId, ended: false };
        this.reportChild(route, { threadId: id, status: "Running" });
      } else if (turn) turn.onStarted(turnId);
    }
    if (method === "thread/status/changed" && route.child) {
      const status = fields(params.status).type;
      if ((status === "idle" || status === "systemError") && route.childTurn) {
        route.childTurn.ended = true;
        this.cancelReadApprovals(id, route.childTurn.id);
      }
      if (status === "active" || status === "systemError") {
        this.reportChild(route, { threadId: id, status: status === "active" ? "Running" : "Failed" });
      } else if (status === "idle" && (!route.status || route.status === "Running")) {
        this.reportChild(route, { threadId: id, status: "Idle" });
      }
    }
    if (method === "turn/completed") {
      const completed = fields(params.turn);
      if (typeof completed.id !== "string") return;
      this.cancelReadApprovals(id, completed.id);
      if (this.unconfirmedTurns.get(id) === completed.id) this.unconfirmedTurns.delete(id);
      const succeeded = completed.status === "completed";
      if (turn && (!turn.id || completed.id === turn.id)) {
        turn.completed.set(completed.id, completed);
        this.finish(turn);
      }
      if (route.child && (!route.childTurn || route.childTurn.id === completed.id)) {
        route.childTurn = { id: completed.id, ended: true };
        this.reportChild(route, {
          threadId: id,
          status: succeeded ? "Complete" : completed.status === "interrupted" ? "Interrupted" : "Failed",
        });
      }
    }
  }
}
