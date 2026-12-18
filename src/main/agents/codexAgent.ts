// Codex SDK agent: runs turns on the user's own Codex account, lazily loading the SDK.

import type { AgentConfig } from "../config";
import { errorText, log } from "../log";
import { CODEX_MISSING_MESSAGE, resolveCodexPath } from "../toolPaths";
import type { CodexResolution } from "../toolPaths";
import type { AgentConversation, AgentReply, ReviewAgent } from "./agent";

type CodexModule = typeof import("@openai/codex-sdk");
type CodexInstance = InstanceType<CodexModule["Codex"]>;
type ThreadOptions = Parameters<CodexInstance["startThread"]>[0];

/**
 * Agent backed by `@openai/codex-sdk`, which drives the local Codex CLI and its `~/.codex` login.
 *
 * Turns run without approval prompts, so the sandbox is the safety boundary: by default it is
 * `read-only` with network off, because PR text may contain prompt injection and the prompt already
 * carries the patch. Writes and network are explicit config opt-ins; a configured `github_token` is
 * passed as `GH_TOKEN` so opted-in `gh` calls can use a read-only token instead of the user's login.
 */
export class CodexAgent implements ReviewAgent {
  /** @inheritdoc */
  readonly name: string = "Codex";
  private readonly config: AgentConfig;
  private readonly runtimeDirectory: string;
  private readonly codexPath: string;
  private codex: CodexInstance | undefined;

  /**
   * Creates the agent without loading the SDK; the SDK is imported on the first turn.
   *
   * @param config Agent settings from the config file.
   * @param runtimeDirectory Directory containing the bundled skills.
   * @param codexPath `[tools] codex_path` from the config: the Codex CLI to run, or empty to find
   *   `codex` on PATH. An invalid path, or no Codex CLI at all, makes each turn fail with an error
   *   saying how to fix it.
   */
  constructor(config: AgentConfig, runtimeDirectory: string, codexPath: string = "") {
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
        log.warn("agent", `Codex CLI not on PATH or in [tools] codex_path; SDK said: ${errorText(error)}`);
        throw new Error(CODEX_MISSING_MESSAGE, { cause: error });
      }
      if (codexPath.path) log.info("agent", `using Codex CLI ${codexPath.path} (${codexPath.source})`);
    }
    return this.codex;
  }

  private codexOptions(
    codexPathOverride: string | undefined,
  ): ConstructorParameters<CodexModule["Codex"]>[0] {
    const options: NonNullable<ConstructorParameters<CodexModule["Codex"]>[0]> = {};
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
    const options: NonNullable<ThreadOptions> = {
      workingDirectory: this.runtimeDirectory,
      skipGitRepoCheck: true,
      sandboxMode: this.config.sandboxMode,
      approvalPolicy: "never",
      networkAccessEnabled: this.config.networkAccess,
    };
    const model = conversation.model || this.config.model;
    const reasoning = conversation.reasoning || this.config.reasoningEffort;
    if (model) options.model = model;
    if (reasoning)
      options.modelReasoningEffort = reasoning as NonNullable<ThreadOptions>["modelReasoningEffort"];
    return options;
  }

  /** @inheritdoc */
  async runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply> {
    const codex: CodexInstance = await this.client();
    const thread = conversation.threadId
      ? codex.resumeThread(conversation.threadId, this.threadOptions(conversation))
      : codex.startThread(this.threadOptions(conversation));
    // A resumed Codex thread already holds the backscroll; a new one gets the stored history.
    const input: string = conversation.threadId ? prompt : withHistory(conversation, prompt);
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
    const turn = await thread.run(input, { outputSchema });
    return { text: turn.finalResponse, threadId: thread.id ?? conversation.threadId };
  }
}

function withHistory(conversation: AgentConversation, prompt: string): string {
  const prior: string = conversation.history
    .filter((message) => message.role !== "system")
    .map((message) => `--- ${message.role} (${message.createdAt}) ---\n${message.body}`)
    .join("\n\n");
  return prior ? `Conversation so far:\n\n${prior}\n\n=== New turn ===\n\n${prompt}` : prompt;
}
