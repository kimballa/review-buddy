// One local Codex App Server connection shared by ReviewBuddy's Codex turns.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { errorText, log } from "../log";
import { ReviewThreadResumeError } from "./agent";
import type { AgentConversation, AgentReply, NativeReviewerEvent } from "./agent";

type RecordValue = Record<string, unknown>;
type Reject = (reason: Error) => void;
type Route = {
  report: (event: NativeReviewerEvent) => void;
  child: boolean;
  name?: string;
  status?: NativeReviewerEvent["status"];
  statusVersion?: number;
};
type Turn = {
  tools?: AgentConversation["tools"];
  id?: string;
  cancelled?: boolean;
  onReasoning?: (summary: string) => void;
  pendingReasoning: Map<string, string[]>;
  replies: Map<string, string>;
  completed: Map<string, RecordValue>;
  resolve: (text: string) => void;
  reject: Reject;
};

const INTERRUPT_CONFIRMATION_MS = 5_000;

function fields(value: unknown): RecordValue {
  return value && typeof value === "object" ? (value as RecordValue) : {};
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
export const REVIEW_FEATURES = { multi_agent: false, multi_agent_v2: false };

export class CodexAppServer {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private readonly ready: Promise<unknown>;
  private projectId: Promise<string | undefined> | undefined;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: Reject }>();
  private readonly turns = new Map<string, Turn>();
  private readonly unconfirmedInterrupts = new Map<string, string>();
  private readonly routes = new Map<string, Route>();
  private nextId = 0;
  closed = false;

  constructor(
    path: string,
    private readonly cwd: string,
    networkAccess: boolean,
    githubToken: string,
    private readonly packagedRuntime: string,
  ) {
    const env = githubToken ? { ...process.env, GH_TOKEN: githubToken } : process.env;
    this.child = spawn(
      path,
      [
        "app-server",
        "-c",
        `sandbox_workspace_write.network_access=${networkAccess}`,
        ...Object.entries(REVIEW_FEATURES).flatMap(([feature, enabled]) => [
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

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
    const error = new Error("Codex App Server disconnected.");
    for (const { reject } of this.pending.values()) reject(error);
    for (const { reject } of this.turns.values()) reject(error);
    this.pending.clear();
    this.turns.clear();
    this.unconfirmedInterrupts.clear();
    for (const [threadId, route] of this.routes) {
      if (route.child && (!route.status || route.status === "Running")) {
        this.reportChild(route, { threadId, status: "Interrupted" });
      }
    }
    this.routes.clear();
  }

  async runTurn(
    threadId: string,
    options: RecordValue,
    input: string,
    outputSchema: RecordValue | undefined,
    report: Route["report"],
    onReasoning?: Turn["onReasoning"],
    tools?: AgentConversation["tools"],
    signal?: AbortSignal,
  ): Promise<AgentReply> {
    await this.ready;
    signal?.throwIfAborted();
    if (this.turns.has(threadId)) throw new Error("Codex thread already has an active ReviewBuddy turn.");
    // Start directly in the existing runtime directory, including for read-only turns.
    const params = { ...options, cwd: this.cwd };
    const result = fields(
      await (threadId
        ? this.resumeThread(threadId, params)
        : this.startThread({ ...params, dynamicTools: tools?.specs })),
    );
    signal?.throwIfAborted();
    const thread = fields(result.thread);
    const id = thread.id;
    if (typeof id !== "string") throw new Error("Codex App Server did not return a thread ID.");
    if (this.turns.has(id)) throw new Error("Codex thread already has an active ReviewBuddy turn.");
    const status = fields(thread.status).type;
    if (
      status === "active" ||
      (this.unconfirmedInterrupts.has(id) && status !== "idle" && status !== "notLoaded")
    ) {
      throw new Error("Codex is still finishing the previous turn. Try again once it is idle.");
    }
    this.unconfirmedInterrupts.delete(id);
    this.routes.set(id, { report, child: false });
    const final = new Promise<string>((resolve, reject) => {
      this.turns.set(id, {
        replies: new Map(),
        completed: new Map(),
        pendingReasoning: new Map(),
        resolve,
        reject,
        onReasoning,
        tools,
      });
    });
    let confirmation: ReturnType<typeof setTimeout> | undefined;
    const interrupt = (): void => {
      const turn = this.turns.get(id);
      if (!turn?.id || turn.cancelled) return;
      turn.cancelled = true;
      if (turn.completed.has(turn.id)) {
        this.finish(turn);
        return;
      }
      this.unconfirmedInterrupts.set(id, turn.id);
      // An interrupt acknowledgment is not a terminal event. Keep the turn reserved while waiting.
      confirmation = setTimeout(() => {
        turn.reject(new Error("Review turn cancelled before Codex confirmed it ended."));
      }, INTERRUPT_CONFIRMATION_MS);
      void this.request("turn/interrupt", { threadId: id, turnId: turn.id }).catch(() => undefined);
    };
    signal?.addEventListener("abort", interrupt, { once: true });
    const start = this.request("turn/start", {
      threadId: id,
      input: [{ type: "text", text: input, text_elements: [] }],
      outputSchema,
    }).then((result) => {
      const turnId = fields(fields(result).turn).id;
      if (typeof turnId !== "string") throw new Error("Codex App Server did not return a turn ID.");
      const turn = this.turns.get(id);
      if (turn) {
        turn.id = turnId;
        if (signal?.aborted) {
          interrupt();
          return;
        }
        for (const summary of turn.pendingReasoning.get(turnId) ?? []) turn.onReasoning?.(summary);
        turn.pendingReasoning.clear();
        this.finish(turn);
      }
    });
    try {
      const [, text] = await Promise.all([start, final]);
      if (signal?.aborted) throw new Error("Review turn cancelled.");
      return { text, threadId: id };
    } finally {
      clearTimeout(confirmation);
      signal?.removeEventListener("abort", interrupt);
      this.turns.delete(id);
    }
  }

  private async resumeThread(threadId: string, params: RecordValue): Promise<unknown> {
    try {
      return await this.request("thread/resume", { ...params, threadId, excludeTurns: true });
    } catch (error: unknown) {
      if (error instanceof AppServerError && error.code === -32600) {
        if (error.message === `no rollout found for thread id ${threadId}`) {
          throw new ReviewThreadResumeError("missing", threadId);
        }
        if (
          error.message ===
          `session ${threadId} is archived. Run \`codex unarchive ${threadId}\` to unarchive it first.`
        ) {
          throw new ReviewThreadResumeError("archived", threadId);
        }
      }
      throw error;
    }
  }

  private async startThread(params: RecordValue): Promise<unknown> {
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

  private request(method: string, params: RecordValue): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Codex App Server disconnected."));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex App Server did not answer ${method}.`));
      }, 30000);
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
      text = JSON.stringify(await turn.tools.call(params.tool, params.arguments));
      success = true;
    } catch (error) {
      text = error instanceof Error ? error.message : "Tool failed";
    }
    if (!this.closed) this.write({ id, result: { success, contentItems: [{ type: "inputText", text }] } });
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
        // Sandbox escalation and other interactive requests stay disabled.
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
    const route = previous ?? { report: parent.report, child: true };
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

  private notification(method: string, params: RecordValue): void {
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
    if (method === "turn/started" && route.child) {
      this.reportChild(route, { threadId: id, status: "Running" });
    }
    if (method === "thread/status/changed" && route.child) {
      const status = fields(params.status).type;
      if (status === "active" || status === "systemError") {
        this.reportChild(route, { threadId: id, status: status === "active" ? "Running" : "Failed" });
      } else if (status === "idle" && (!route.status || route.status === "Running")) {
        this.reportChild(route, { threadId: id, status: "Idle" });
      }
    }
    if (method === "turn/completed") {
      const completed = fields(params.turn);
      if (typeof completed.id === "string" && this.unconfirmedInterrupts.get(id) === completed.id) {
        this.unconfirmedInterrupts.delete(id);
      }
      const succeeded = completed.status === "completed";
      if (turn && typeof completed.id === "string" && (!turn.id || completed.id === turn.id)) {
        turn.completed.set(completed.id, completed);
        this.finish(turn);
      }
      if (route.child) {
        this.reportChild(route, {
          threadId: id,
          status: succeeded ? "Complete" : completed.status === "interrupted" ? "Interrupted" : "Failed",
        });
      }
    }
  }
}
