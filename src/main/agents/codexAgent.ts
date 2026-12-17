// Codex SDK agent: runs turns on the user's own Codex account, lazily loading the SDK.

import type { AgentConfig } from "../config";
import { checkToolPath } from "../toolPaths";
import type { ToolPathCheck } from "../toolPaths";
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
  private readonly fallbackWorkingDirectory: string;
  private readonly codexPath: string;
  private codex: CodexInstance | undefined;

  /**
   * Creates the agent without loading the SDK; the SDK is imported on the first turn.
   *
   * @param config Agent settings from the config file.
   * @param fallbackWorkingDirectory Directory used when `working_directory` is not configured.
   * @param codexPath `[tools] codex_path` from the config: the Codex CLI to run, or empty for the
   *   CLI bundled with the SDK. An invalid path makes each turn fail with an error naming the key.
   */
  constructor(config: AgentConfig, fallbackWorkingDirectory: string, codexPath: string = "") {
    this.config = config;
    this.fallbackWorkingDirectory = fallbackWorkingDirectory;
    this.codexPath = codexPath;
  }

  private async client(): Promise<CodexInstance> {
    if (!this.codex) {
      const codexPath: ToolPathCheck = checkToolPath(this.codexPath, "codex_path");
      if (!codexPath.ok) throw new Error(codexPath.error);
      // Lazy import keeps startup fast and lets the app run when Codex is missing or signed out.
      const sdk: CodexModule = await import("@openai/codex-sdk");
      this.codex = new sdk.Codex(this.codexOptions(codexPath.path));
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

  private threadOptions(): ThreadOptions {
    const options: NonNullable<ThreadOptions> = {
      workingDirectory: this.config.workingDirectory || this.fallbackWorkingDirectory,
      skipGitRepoCheck: true,
      sandboxMode: this.config.sandboxMode,
      approvalPolicy: "never",
      networkAccessEnabled: this.config.networkAccess,
    };
    if (this.config.model) options.model = this.config.model;
    if (this.config.reasoningEffort) {
      options.modelReasoningEffort = this.config
        .reasoningEffort as NonNullable<ThreadOptions>["modelReasoningEffort"];
    }
    return options;
  }

  /** @inheritdoc */
  async runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply> {
    const codex: CodexInstance = await this.client();
    const thread = conversation.threadId
      ? codex.resumeThread(conversation.threadId, this.threadOptions())
      : codex.startThread(this.threadOptions());
    // A resumed Codex thread already holds the backscroll; a new one gets the stored history.
    const input: string = conversation.threadId ? prompt : withHistory(conversation, prompt);
    const turn = await thread.run(input);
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
