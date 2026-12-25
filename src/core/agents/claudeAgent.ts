// Claude agent: runs each turn as one process of the user's own `claude`, through the Claude Agent SDK.

import type {
  CanUseTool,
  McpSdkServerConfigWithInstance,
  Options,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AgentConfig, AgentTurnSettings } from "../config";
import { errorText, log } from "../log";
import type { SkillIndex } from "../skillFiles";
import { limitToolPayload, renderToolPreview } from "../toolPayload";
import { resolveClaudePath } from "../toolPaths";
import { ReviewThreadResumeError } from "./agent";
import type { AgentConversation, AgentReply, ReviewAgent } from "./agent";
import { resolveCheckout } from "./checkout";
import { claudeOptions, SKILL_PLUGIN, TOOL_SERVER } from "./claudeOptions";
import { withHistory } from "./history";

type ClaudeSdk = Pick<
  typeof import("@anthropic-ai/claude-agent-sdk"),
  "query" | "archiveSession" | "unarchiveSession" | "deleteSession"
>;
type ClaudeSettings = AgentConfig & AgentTurnSettings;
type Effort = Options["effort"];

/** First version that takes its settings privately, instead of on the command line. */
const MINIMUM_VERSION = [2, 1, 327];
const VERSION_TIMEOUT_MS = 20_000;
const MISSING_SESSION = /No conversation found with session ID|not found in any project directory/;

const run = promisify(execFile);

/** Checks that the CLI is new enough, and explains how to update it when it is not. */
async function requireVersion(path: string): Promise<void> {
  const { stdout } = await run(path, ["--version"], { timeout: VERSION_TIMEOUT_MS });
  const version = /(\d+)\.(\d+)\.(\d+)/.exec(stdout)?.slice(1).map(Number);
  const difference = version?.map((part, index) => part - MINIMUM_VERSION[index]).find((part) => part !== 0);
  if (!version || (difference ?? 0) < 0)
    throw new Error(
      `ReviewBuddy needs Claude Code ${MINIMUM_VERSION.join(".")} or later, and found ${stdout.trim() || "an unknown version"} at ${path}. Run \`claude update\`.`,
    );
}

function toolDescription(tool: string): string {
  if (tool === "Read") return "Reading files.";
  if (tool === "Grep" || tool === "Glob") return "Searching files.";
  if (tool === "Bash") return "Running a shell command.";
  if (tool === "Edit" || tool === "Write") return "Applying file changes.";
  if (tool === "WebSearch") return "Searching the web.";
  const name = tool.startsWith("mcp__") ? tool.split("__").slice(2).join("__") : tool;
  return /^[\w.-]{1,120}$/.test(name) ? `Calling ${name}.` : "Calling a tool.";
}

/** Calls that Claude makes for its own bookkeeping, which neither count nor show. */
const INTERNAL_TOOLS = new Set(["ToolSearch", "StructuredOutput"]);

/** Offers ReviewBuddy's tools to Claude from this process. */
function toolServer({
  specs,
  call,
}: NonNullable<AgentConversation["tools"]>): McpSdkServerConfigWithInstance {
  const server = new Server({ name: TOOL_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: specs.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema: inputSchema as { type: "object" },
      _meta: { "anthropic/alwaysLoad": true },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const result = await call(params.name, params.arguments);
      return { content: [{ type: "text", text: JSON.stringify(result) ?? "null" }] };
    } catch (error: unknown) {
      return { content: [{ type: "text", text: errorText(error) }], isError: true };
    }
  });
  // The SDK only connects the server to a transport, which the lower-level class does as well.
  const instance = server as unknown as McpSdkServerConfigWithInstance["instance"];
  return { type: "sdk", name: TOOL_SERVER, instance };
}

/** Agent backed by the user's installed Claude Code. */
export class ClaudeAgent implements ReviewAgent {
  readonly name: string = "Claude";
  readonly platform = "claude";
  readonly checkoutSkills = join(".claude", "skills");
  private sdk: Promise<ClaudeSdk> | undefined;
  private checked: string | undefined;
  private readonly turns = new Set<AbortController>();

  /**
   * Creates the agent without loading the SDK, which is imported on the first turn.
   *
   * @param config Agent settings, with the Claude model settings to use when a turn has none of its own.
   * @param runtimeDirectory ReviewBuddy's runtime, which holds its skills.
   * @param claudePath `[claude] path` from the config, or empty to find `claude` on PATH.
   * @param builtInSkills ReviewBuddy's own skills, which the runtime's plugin provides.
   * @param loadSdk Imports the SDK.
   */
  constructor(
    private readonly config: ClaudeSettings,
    private readonly runtimeDirectory: string,
    private readonly claudePath: string,
    private readonly builtInSkills: SkillIndex,
    private readonly loadSdk: () => Promise<ClaudeSdk> = () => import("@anthropic-ai/claude-agent-sdk"),
  ) {}

  mentionSkill(name: string): string {
    return this.builtInSkills.has(name) ? `/${SKILL_PLUGIN}:${name}` : `/${name}`;
  }

  close(): void {
    for (const turn of this.turns) turn.abort();
  }

  async setThreadArchived(threadId: string, archived: boolean): Promise<void> {
    const sdk = await this.client();
    try {
      await (archived ? sdk.archiveSession(threadId) : sdk.unarchiveSession(threadId));
    } catch (error: unknown) {
      if (MISSING_SESSION.test(errorText(error)))
        throw new ReviewThreadResumeError("missing", threadId, this.name);
      throw error;
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    const sdk = await this.client();
    try {
      await sdk.deleteSession(threadId);
    } catch (error: unknown) {
      if (!MISSING_SESSION.test(errorText(error))) throw error;
    }
  }

  async summarizeChat(message: string, signal: AbortSignal): Promise<string> {
    const { text } = await this.query(
      "Summarize the user's opening message as a specific conversation title of at most 60 characters. Return only the title in plain text.\n\n" +
        message,
      { ...(await this.baseOptions()), ...NO_TOOLS, model: "haiku", thinking: { type: "disabled" } },
      { prKey: "", threadId: "", history: [], signal },
    );
    return text;
  }

  /** @inheritdoc */
  async runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply> {
    const settings = conversation.settings ?? this.config;
    const limit = settings.maxToolCalls;
    const model = conversation.model || settings.model;
    const effort = conversation.reasoning || settings.reasoningEffort;
    const options = {
      ...(await this.baseOptions()),
      ...(model && { model }),
      ...(effort && { effort: effort as Effort }),
      thinking: { type: "adaptive", display: "summarized" },
      ...(conversation.reviewerNames && {
        outputFormat: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: {
              reviewers: { type: "array", items: { type: "string", enum: conversation.reviewerNames } },
            },
            required: ["reviewers"],
            additionalProperties: false,
          },
        },
      }),
    } satisfies Options;
    if (limit === 0) {
      const { text } = await this.query(
        withHistory(conversation, prompt) +
          "\n\nTools are disabled for this turn. Review the supplied evidence and state any gaps.",
        { ...options, ...NO_TOOLS },
        conversation,
      );
      return { text, threadId: "" };
    }

    const { threadId } = conversation;
    if (threadId) await conversation.beforeResumeThread?.(threadId);
    const { workingDirectory, patchDirectories = [], tools } = conversation;
    const checkout = workingDirectory && (await resolveCheckout(workingDirectory, this.runtimeDirectory));
    const personal = (conversation.skills ?? []).filter(({ name }) => !this.builtInSkills.has(name));
    const input = [
      threadId ? prompt : withHistory(conversation, prompt),
      limit != null
        ? `Use at most ${limit} tools in this turn. Leave enough budget to report your findings.`
        : "",
      checkout ? `The checkout for this PR is ${checkout}.` : "",
      personal.length
        ? "The user asked for these skills. If the Skill tool cannot run one, read its file and follow it: " +
          personal.map(({ name, path }) => `/${name} (${path})`).join(", ")
        : "",
    ];
    return this.query(
      input.filter(Boolean).join("\n\n"),
      {
        ...options,
        ...claudeOptions(settings, options.cwd, [...(checkout ? [checkout] : []), ...patchDirectories]),
        plugins: [{ type: "local", path: options.cwd }],
        canUseTool: this.permissionPrompt(conversation),
        ...(tools?.specs.length && { mcpServers: { [TOOL_SERVER]: toolServer(tools) } }),
        ...(threadId ? { resume: threadId } : { sessionId: randomUUID() }),
      },
      conversation,
      limit,
    );
  }

  private client(): Promise<ClaudeSdk> {
    this.sdk ??= this.loadSdk().catch((error: unknown) => {
      this.sdk = undefined;
      throw error;
    });
    return this.sdk;
  }

  /** Options for every process, once the CLI is known to be usable. */
  private async baseOptions(): Promise<Options & { cwd: string }> {
    // Resolved per turn, so a CLI installed while the app runs is picked up.
    const claude = resolveClaudePath(this.claudePath);
    if (!claude.ok) throw new Error(claude.error);
    if (this.checked !== claude.path) {
      await requireVersion(claude.path);
      this.checked = claude.path;
      log.info("agent", `using Claude CLI ${claude.path} (${claude.source})`);
    }
    return {
      pathToClaudeCodeExecutable: claude.path,
      cwd: await realpath(this.runtimeDirectory),
      env: {
        ...process.env,
        // A review ends with its reply, so nothing may keep running after it.
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
        ...(this.config.githubToken && { GH_TOKEN: this.config.githubToken }),
      },
      systemPrompt: { type: "preset", preset: "claude_code" },
      settingsDelivery: "initialize",
      // Prompts quote PR text, where `@path` must not attach a file and `/name` must not run a command.
      verbatimPrompts: true,
    };
  }

  /**
   * Shows Claude's own permission prompts as ReviewBuddy's approval cards. Each approval covers one call.
   * The rules Claude suggests for the session cover whole folders, which the card would not show.
   */
  private permissionPrompt({ onToolApproval, onTool, signal: turn }: AgentConversation): CanUseTool {
    return async (tool, input, { signal: prompt, description }) => {
      onTool?.(`Requested permission for ${tool}.`);
      try {
        if (!onToolApproval)
          throw new Error("ReviewBuddy cannot ask for this permission here. Do not retry.");
        await onToolApproval(
          turn ? AbortSignal.any([turn, prompt]) : prompt,
          tool,
          [description, renderToolPreview(input)].filter(Boolean).join("\n\n"),
        );
        return { behavior: "allow" };
      } catch (error: unknown) {
        return { behavior: "deny", message: errorText(error) };
      }
    };
  }

  /** Runs one process to its result. */
  private async query(
    prompt: string,
    options: Options,
    conversation: AgentConversation,
    maxToolCalls?: number | null,
  ): Promise<AgentReply> {
    const sdk = await this.client();
    const { signal, onThread, onTool, onReasoning, onChatDelivery } = conversation;
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    let calls = 0;
    this.turns.add(controller);
    const running = new Map<string, { description: string; input: string }>();
    let sessionId = "";
    let reply: AgentReply | undefined;

    const receive = (message: SDKMessage): void => {
      if (message.type === "system" && message.subtype === "init") {
        sessionId = message.session_id;
        onChatDelivery?.("accepted");
        if (options.persistSession !== false) onThread?.(sessionId);
        for (const { plugin, type } of message.plugin_errors ?? [])
          log.warn("agent", `Claude could not load plugin ${plugin}: ${type}`);
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "thinking") onReasoning?.(block.thinking);
          if (block.type !== "tool_use" || INTERNAL_TOOLS.has(block.name)) continue;
          if (maxToolCalls != null && ++calls > maxToolCalls) {
            controller.abort(
              new Error(`Agent reached the tool call limit of ${maxToolCalls} for this turn.`),
            );
            return;
          }
          const description = toolDescription(block.name);
          const input = renderToolPreview((block.input ?? {}) as Record<string, unknown>);
          running.set(block.id, { description, input });
          onTool?.(description, { id: block.id, input });
        }
      } else if (message.type === "user" && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (block.type !== "tool_result") continue;
          const started = running.get(block.tool_use_id);
          if (!started) continue;
          running.delete(block.tool_use_id);
          const { content = "" } = block;
          const output =
            typeof content === "string"
              ? content
              : content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
          onTool?.(started.description, {
            id: block.tool_use_id,
            input: started.input,
            output: limitToolPayload(output),
          });
        }
      } else if (message.type === "result") {
        if (message.subtype !== "success") throw new Error(message.errors.join("\n") || message.subtype);
        if (message.is_error) throw new Error(message.result || "Claude could not finish the turn.");
        const structured = options.outputFormat ? message.structured_output : undefined;
        reply = {
          text: structured === undefined ? message.result : JSON.stringify(structured),
          threadId: options.persistSession === false ? "" : sessionId,
        };
      }
    };

    try {
      onChatDelivery?.("dispatching");
      // Aborting makes the SDK end the process, by force if it has to, and then this stream.
      for await (const message of sdk.query({ prompt, options: { ...options, abortController: controller } }))
        receive(message);
      controller.signal.throwIfAborted();
      if (!reply) throw new Error("Claude ended without a reply.");
      return reply;
    } catch (error: unknown) {
      controller.signal.throwIfAborted();
      if (options.resume && MISSING_SESSION.test(errorText(error))) {
        onChatDelivery?.("pending");
        throw new ReviewThreadResumeError("missing", options.resume, this.name);
      }
      // Nothing reached Claude, so the message can be sent again.
      if (!sessionId) onChatDelivery?.("pending");
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.turns.delete(controller);
      // Ends the process when the turn failed for a reason of ReviewBuddy's own.
      if (!reply) controller.abort();
    }
  }
}

/** A process that only answers, and leaves no saved session. The user's settings may say how to reach Claude. */
const NO_TOOLS = {
  tools: [],
  settingSources: ["user"],
  strictMcpConfig: true,
  persistSession: false,
  settings: { autoMemoryEnabled: false },
} satisfies Partial<Options>;
