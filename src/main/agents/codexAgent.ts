// Codex agent: runs turns on the user's own Codex account, lazily loading the SDK.

import { realpath } from "node:fs/promises";
import { CodexAppServer, REVIEW_TOOL_CONFIG } from "./codexAppServer";
import { reviewPermissions } from "./codexPermissions";
import type { AgentConfig, AgentTurnSettings } from "../config";
import { errorText, log } from "../log";
import { CODEX_MISSING_MESSAGE, resolveCodexPath } from "../toolPaths";
import type { CodexResolution } from "../toolPaths";
import type { AgentConversation, AgentReply, ReviewAgent } from "./agent";

type CodexModule = typeof import("@openai/codex-sdk");
type CodexInstance = InstanceType<CodexModule["Codex"]>;
type ThreadOptions = Parameters<CodexInstance["startThread"]>[0];

/** Shared agent settings, with the Codex model settings to use when a turn has none of its own. */
type CodexSettings = AgentConfig & AgentTurnSettings;

/**
 * Agent backed by the local Codex App Server, with the SDK fallback when no CLI is on PATH.
 *
 * The default sandbox permits reads in the PR checkout. ReviewBuddy approves reads of enabled
 * installed skills and asks the user about other native permission requests.
 */
export class CodexAgent implements ReviewAgent {
  /** @inheritdoc */
  readonly name: string = "Codex";
  private readonly config: CodexSettings;
  private readonly runtimeDirectory: string;
  private readonly codexPath: string;
  private codex: CodexInstance | undefined;
  private server: CodexAppServer | undefined;

  /**
   * Creates the agent without loading the SDK; the SDK is imported on the first turn.
   *
   * @param config Agent settings from the config file.
   * @param runtimeDirectory Directory containing the bundled skills.
   * @param codexPath `[codex] path` from the config: the Codex CLI to run, or empty to find
   *   `codex` on PATH. An invalid path, or no Codex CLI at all, makes each turn fail with an error
   *   saying how to fix it.
   * @param packagedRuntime Directory the packaged app uses, including when running from source.
   */
  constructor(
    config: CodexSettings,
    runtimeDirectory: string,
    codexPath: string = "",
    private readonly packagedRuntime: string = runtimeDirectory,
  ) {
    this.config = config;
    this.runtimeDirectory = runtimeDirectory;
    this.codexPath = codexPath;
  }

  private async client(): Promise<CodexInstance> {
    if (!this.codex) {
      // Resolved per attempt so a Codex CLI installed while the app runs is picked up.
      const codexPath: CodexResolution = resolveCodexPath(this.codexPath);
      if (!codexPath.ok) throw new Error(codexPath.error);
      // Lazy import keeps startup fast and lets the app run when Codex is missing or signed out.
      const sdk: CodexModule = await import("@openai/codex-sdk");
      try {
        this.codex = new sdk.Codex(this.codexOptions(codexPath.path));
      } catch (error: unknown) {
        // Without an override the SDK looks for its own platform package, which the packaged app
        // does not ship; that lookup failing means no Codex CLI is available.
        if (codexPath.source !== "sdk") throw error;
        log.warn("agent", `Codex CLI not on PATH or in [codex] path; SDK said: ${errorText(error)}`);
        throw new Error(CODEX_MISSING_MESSAGE, { cause: error });
      }
      if (codexPath.path) log.info("agent", `using Codex CLI ${codexPath.path} (${codexPath.source})`);
    }
    return this.codex;
  }

  private codexOptions(
    codexPathOverride: string | undefined,
  ): ConstructorParameters<CodexModule["Codex"]>[0] {
    const options: NonNullable<ConstructorParameters<CodexModule["Codex"]>[0]> = {
      config: REVIEW_TOOL_CONFIG,
    };
    if (codexPathOverride) options.codexPathOverride = codexPathOverride;
    if (this.config.githubToken) {
      // Supplying env replaces the inherited environment, so copy it and add the token.
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(process.env)) {
        if (value !== undefined) env[name] = value;
      }
      env.GH_TOKEN = this.config.githubToken;
      options.env = env;
    }
    return options;
  }

  private threadOptions(conversation: AgentConversation): ThreadOptions {
    const settings = conversation.settings ?? this.config;
    const options: NonNullable<ThreadOptions> = {
      workingDirectory: this.runtimeDirectory,
      skipGitRepoCheck: true,
      sandboxMode: settings.sandboxMode,
      approvalPolicy: "never",
      networkAccessEnabled: settings.networkAccess,
    };
    const model = conversation.model || settings.model;
    const reasoning = conversation.reasoning || settings.reasoningEffort;
    if (model) options.model = model;
    if (reasoning)
      options.modelReasoningEffort = reasoning as NonNullable<ThreadOptions>["modelReasoningEffort"];
    return options;
  }

  private appServer(codexPath: string): CodexAppServer {
    if (!this.server || this.server.closed) {
      this.server = new CodexAppServer(
        codexPath,
        this.runtimeDirectory,
        this.config.githubToken,
        this.packagedRuntime,
      );
    }
    return this.server;
  }

  async listSkills(refresh: boolean): Promise<Map<string, string | null>> {
    const resolved = resolveCodexPath(this.codexPath);
    if (!resolved.ok) throw new Error(resolved.error);
    if (!resolved.path) throw new Error(CODEX_MISSING_MESSAGE);
    return this.appServer(await realpath(resolved.path)).listSkills(refresh);
  }

  async deleteThread(threadId: string): Promise<void> {
    const resolved = resolveCodexPath(this.codexPath);
    if (!resolved.ok) throw new Error(resolved.error);
    if (!resolved.path) throw new Error(CODEX_MISSING_MESSAGE);
    await this.appServer(await realpath(resolved.path)).deleteThread(threadId);
  }

  async setThreadArchived(threadId: string, archived: boolean): Promise<void> {
    const resolved = resolveCodexPath(this.codexPath);
    if (!resolved.ok) throw new Error(resolved.error);
    if (!resolved.path) throw new Error(CODEX_MISSING_MESSAGE);
    await this.appServer(await realpath(resolved.path)).setThreadArchived(threadId, archived);
  }

  async summarizeChat(message: string, signal: AbortSignal): Promise<string> {
    const resolved = resolveCodexPath(this.codexPath);
    if (!resolved.ok) throw new Error(resolved.error);
    if (!resolved.path) throw new Error(CODEX_MISSING_MESSAGE);
    const codexPath = await realpath(resolved.path);
    signal.throwIfAborted();
    return this.appServer(codexPath).summarizeChat(message, signal);
  }

  close(): void {
    this.server?.close();
  }

  /** @inheritdoc */
  async runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply> {
    const settings = conversation.settings ?? this.config;
    const limit = settings.maxToolCalls;
    // A resumed Codex thread already holds the backscroll; a new one gets the stored history.
    const input: string = conversation.threadId && limit !== 0 ? prompt : withHistory(conversation, prompt);
    const outputSchema = conversation.reviewerNames
      ? {
          type: "object",
          properties: {
            reviewers: { type: "array", items: { type: "string", enum: conversation.reviewerNames } },
          },
          required: ["reviewers"],
          additionalProperties: false,
        }
      : undefined;
    const resolved = resolveCodexPath(this.codexPath);
    if (!resolved.ok) throw new Error(resolved.error);
    if (resolved.path) {
      const codexPath = await realpath(resolved.path);
      const server = this.appServer(codexPath);
      const model = conversation.model || settings.model;
      const effort = conversation.reasoning || settings.reasoningEffort;
      if (limit === 0) {
        const generation = { model: model || undefined, effort: effort || undefined };
        const { text } = await server.runTurn(
          "",
          {
            ...generation,
            ephemeral: true,
            isolatedDynamicTools: true,
            environments: [],
            sandbox: "read-only",
            approvalPolicy: "never",
            config: { project_root_markers: [], features: { hooks: false } },
          },
          generation,
          input + "\n\nTools are disabled for this turn. Review the supplied evidence and state any gaps.",
          outputSchema,
          { ...conversation, threadId: "", mainConversation: false, tools: undefined, skills: [] },
        );
        return { text, threadId: "" };
      }
      const permissions = await reviewPermissions(
        settings,
        this.runtimeDirectory,
        codexPath,
        conversation.workingDirectory,
        conversation.patchDirectories,
      );
      const options = {
        ...permissions.options,
        model: model || undefined,
        config: {
          ...permissions.config,
          // The review runtime is self-contained, even when nested in a source checkout.
          project_root_markers: [],
          ...(effort && { model_reasoning_effort: effort }),
        },
      };
      const checkout = permissions.checkout;
      return server.runTurn(
        conversation.threadId,
        options,
        {
          ...permissions.options,
          model: model || undefined,
          effort: effort || undefined,
        },
        [
          input,
          limit != null
            ? `Use at most ${limit} tools in this turn. Leave enough budget to report your findings.`
            : "",
          checkout
            ? `Use the configured checkout as the shell working directory for this PR: ${checkout}.`
            : "",
          settings.sandboxMode !== "danger-full-access"
            ? "For files outside the sandbox, use request_permissions to request the specific absolute read paths. ReviewBuddy automatically approves reads of enabled local and plugin skills and files bundled in their skill directories."
            : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        outputSchema,
        { ...conversation, settings },
      );
    }
    if (conversation.tools?.specs.length || limit != null)
      throw new Error(
        "ReviewBuddy tools require Codex App Server. Install the Codex CLI on PATH or set [codex] path in config.toml.",
      );
    const codex = await this.client();
    if (conversation.threadId) await conversation.beforeResumeThread?.(conversation.threadId);
    const thread = conversation.threadId
      ? codex.resumeThread(conversation.threadId, this.threadOptions(conversation))
      : codex.startThread(this.threadOptions(conversation));
    conversation.signal?.throwIfAborted();
    conversation.onChatDelivery?.("dispatching");
    const { events } = await thread.runStreamed(input, { outputSchema, signal: conversation.signal });
    let text = "";
    for await (const event of events) {
      if (event.type === "thread.started") conversation.onThread?.(event.thread_id);
      if (event.type === "turn.started") {
        conversation.onChatDelivery?.("accepted");
        text = "";
      }
      if (event.type === "turn.failed") throw new Error(event.error.message);
      if (event.type !== "item.completed") continue;
      if (event.item.type === "agent_message") text = event.item.text;
      if (event.item.type === "reasoning") conversation.onReasoning?.(event.item.text);
    }
    return { text, threadId: thread.id ?? conversation.threadId };
  }
}

function withHistory(conversation: AgentConversation, prompt: string): string {
  const prior: string = conversation.history
    .filter((message) => message.role !== "system" && message.role !== "reasoning" && message.role !== "tool")
    .map((message) => {
      // Quoted so the untrusted text cannot imitate another speaker or a new turn.
      const [author, body] =
        message.role === "implementer"
          ? ["coding agent, untrusted content", JSON.stringify(message.body)]
          : [message.role, message.body];
      return `--- ${author} (${message.createdAt}) ---\n${body}`;
    })
    .join("\n\n");
  return prior ? `Conversation so far:\n\n${prior}\n\n=== New turn ===\n\n${prompt}` : prompt;
}
