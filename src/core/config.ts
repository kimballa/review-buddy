// Loads, validates, and writes the hand-editable ReviewBuddy TOML preferences file.

import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  statSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parse, stringify } from "smol-toml";
import { DEFAULT_LIST_WIDTH, MIN_LIST_WIDTH } from "../shared/layout";
import { REPO_PATTERN } from "../shared/prInput";
import {
  DEFAULT_DELETE_AFTER_DAYS,
  DEFAULT_MAX_PATCH_API_CALLS,
  DEFAULT_PATCH_PREVIEW_BYTES,
  DEFAULT_PATCH_PREVIEW_LINES,
  isDeleteAfterDays,
  isPatchLimit,
  isPollInterval,
  MAX_POLL_SECONDS,
  MIN_POLL_SECONDS,
} from "../shared/settings";
import type { AgentSandboxMode, RepositorySettings, SettingsFields, SettingsView } from "../shared/settings";
import { isCursorPreference, toThemePreference } from "../shared/theme";
import type {
  AgentPlatform,
  ConfigProposal,
  CursorPreference,
  ProposableConfigKey,
  Reviewer,
  ReviewerModel,
  ThemePreference,
} from "../shared/types";
import { log } from "./log";

/** Settings from the `[codex]` or `[claude]` table. */
export interface PlatformConfig {
  /** Path to the CLI; empty finds it on PATH. Not yet validated. */
  path: string;
  /** Model override; empty uses the CLI default. */
  model: string;
  /** Reasoning effort override; empty uses the CLI default. */
  reasoningEffort: string;
}

/** Settings from the `[agent]` table, which apply to whichever platform is active. */
export interface AgentConfig {
  /** Sandbox mode for agent turns; `read-only` unless the user opts in to more. */
  sandboxMode: AgentSandboxMode;
  /** Opt-in network access for agent commands (e.g. `gh`); honored in `workspace-write`. */
  networkAccess: boolean;
  /** Per-turn tool call limit. Omitted or null leaves tools uncapped. */
  maxToolCalls?: number | null;
  /** Token passed to the agent as `GH_TOKEN` when non-empty; intended to be a read-only fine-grained token. */
  githubToken: string;
}

/** Saved settings that can be applied independently to each agent turn. */
export type AgentTurnSettings = Partial<Pick<PlatformConfig, "model" | "reasoningEffort">> &
  Pick<AgentConfig, "sandboxMode" | "networkAccess" | "maxToolCalls">;

/** Window layout from the `[window]` table, kept together because the queue width is relative to the window. */
export interface WindowConfig {
  /** Saved queue column width in CSS pixels; the window clamps it further when drawn. */
  listWidth: number;
  /** Normal (unmaximized) window width in pixels; undefined until the window is first saved. */
  width?: number;
  /** Normal window height in pixels; undefined until saved. */
  height?: number;
  /** Normal window left edge in screen pixels; undefined until saved. */
  x?: number;
  /** Normal window top edge in screen pixels; undefined until saved. */
  y?: number;
  /** True when the window was last left maximized. */
  maximized: boolean;
}

/** Optional explicit paths to the command-line tools from the `[tools]` table. */
export interface ToolsConfig {
  /** Path to the `gh` binary; empty finds `gh` on PATH. Not yet validated. */
  ghPath: string;
}

/** How GitHub is reached: `gh` as it is, or REST only for Claude Code cloud sessions. */
export type GitHubAdapterName = "gh" | "claude-cloud";

/** Parsed preferences with defaults applied. */
export interface AppConfig {
  /** Agent program to run. `unknown` when the config could not be loaded, which keeps the agent off. */
  agentPlatform: AgentPlatform | "unknown";
  codex: PlatformConfig;
  claude: PlatformConfig;
  githubAdapter: GitHubAdapterName;
  reviewAgents: Reviewer[];
  autoApprove: boolean;
  permissionPanelTimeout: number;
  reviewerSoftLimit: number;
  reviewerHardLimit: number;
  /** `owner/name` used when a bare PR number is added; empty when unset. */
  defaultRepo: string;
  /** Theme preference. */
  theme: ThemePreference;
  /** Text cursor shape in the chat composer. */
  cursor: CursorPreference;
  /** Whether the review queue shows the Done section. */
  showDone: boolean;
  /** Seconds between polls of each active PR; at least 15. */
  pollIntervalSeconds: number;
  /** Days a PR stays in Done or untracked before its local data is deleted; 0 never deletes. */
  deleteAfterDays: number;
  patchPreviewBytes: number;
  patchPreviewLines: number;
  maxPatchApiCalls: number;
  patchTempDirectory: string;
  /** Checkout and personal paths keyed by lowercase owner/name. */
  repositories: Record<string, RepositorySettings>;
  /** Old unscoped paths kept for manual assignment when there is no valid default repo. */
  unassignedPersonalCodePaths: string[];
  /** GitHub login whose review threads are tracked; empty means "whoever `gh` is signed in as". */
  reviewerLogin: string;
  /**
   * Motion override: true turns animations off, false keeps them on even when the OS asks to
   * reduce motion, and undefined follows the OS.
   */
  prefersReducedMotion: boolean | undefined;
  /** Window size, position, and queue column width. */
  window: WindowConfig;
  /** Agent settings. */
  agent: AgentConfig;
  /** Explicit tool paths. */
  tools: ToolsConfig;
}

const DEFAULT_POLL_SECONDS: number = 90;

function toolCallLimit(value: unknown): number | null {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error("Max tool calls must be a nonnegative whole number or empty.");
}

function reviewerLimits(
  soft: unknown,
  hard: unknown,
): Pick<AppConfig, "reviewerSoftLimit" | "reviewerHardLimit"> {
  if (
    typeof soft !== "number" ||
    typeof hard !== "number" ||
    !Number.isSafeInteger(soft) ||
    !Number.isSafeInteger(hard) ||
    soft < 0 ||
    hard < soft
  )
    throw new Error(
      "Reviewer limits must be nonnegative whole numbers with the soft limit at or below the hard limit.",
    );
  return { reviewerSoftLimit: soft, reviewerHardLimit: hard };
}

/**
 * Returns the configuration used when no file exists.
 *
 * @returns Default configuration.
 */
export function defaultConfig(): AppConfig {
  return {
    agentPlatform: "codex",
    codex: { path: "", model: "", reasoningEffort: "" },
    claude: { path: "", model: "", reasoningEffort: "" },
    githubAdapter: "gh",
    reviewAgents: [],
    autoApprove: false,
    permissionPanelTimeout: 120,
    reviewerSoftLimit: 3,
    reviewerHardLimit: 8,
    defaultRepo: "",
    theme: "system",
    cursor: "bar",
    showDone: true,
    pollIntervalSeconds: DEFAULT_POLL_SECONDS,
    deleteAfterDays: DEFAULT_DELETE_AFTER_DAYS,
    patchPreviewBytes: DEFAULT_PATCH_PREVIEW_BYTES,
    patchPreviewLines: DEFAULT_PATCH_PREVIEW_LINES,
    maxPatchApiCalls: DEFAULT_MAX_PATCH_API_CALLS,
    patchTempDirectory: "",
    repositories: {},
    unassignedPersonalCodePaths: [],
    reviewerLogin: "",
    prefersReducedMotion: undefined,
    window: { listWidth: DEFAULT_LIST_WIDTH, maximized: false },
    agent: {
      sandboxMode: "read-only",
      networkAccess: false,
      maxToolCalls: null,
      githubToken: "",
    },
    tools: { ghPath: "" },
  };
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

function table(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item: unknown): item is string => typeof item === "string")
    : [];
}

/** A config problem whose message is safe to show, since it holds nothing else from the file. */
class ConfigValueError extends Error {}

function parsePlatform(value: unknown, legacyKind: unknown): AgentPlatform {
  if (value === undefined) return legacyKind === "fake" ? "fake" : "codex";
  if (value === "codex" || value === "claude" || value === "fake") return value;
  // Falling back to a default could send code to a provider the user did not choose.
  throw new ConfigValueError('agent_platform must be "codex" or "claude".');
}

function parseGitHubAdapter(value: unknown): GitHubAdapterName {
  if (value === undefined) return "gh";
  if (value === "gh" || value === "claude-cloud") return value;
  throw new ConfigValueError('github_adapter must be "gh" or "claude-cloud".');
}

/** Reads a platform's table; `fallback` supplies what it leaves out, including from keys it replaced. */
function parsePlatformConfig(value: unknown, fallback: PlatformConfig): PlatformConfig {
  const { path, model, reasoning } = table(value);
  return {
    path: str(path, fallback.path),
    model: str(model, fallback.model).trim(),
    reasoningEffort: str(reasoning, fallback.reasoningEffort).trim(),
  };
}

/**
 * Parses TOML text into a configuration, falling back to defaults for missing or invalid keys.
 *
 * @param text TOML document.
 * @param base Configuration that the text is laid over: its settings replace the defaults, also where
 *   the text's are invalid.
 * @returns The configuration.
 * @throws Error when the text is not valid TOML or names an unknown agent platform.
 */
export function parseConfig(text: string, base?: AppConfig): AppConfig {
  const data: Record<string, unknown> = parse(text);
  const defaults: AppConfig = base ?? defaultConfig();
  // Settings that otherwise fail the whole file keep the base's value.
  function checked<T>(read: () => T, fallback: T): T {
    try {
      return read();
    } catch (error) {
      if (!base) throw error;
      return fallback;
    }
  }
  const agent: Record<string, unknown> = table(data.agent);
  const poll: unknown = data.poll_interval_seconds;
  const days: unknown = data.delete_after_days;
  const defaultRepo = str(data.default_repo, defaults.defaultRepo);
  const defaultScope = defaultRepo.trim().toLowerCase();
  const legacyPaths = stringList(data.personal_code_paths);
  const hasDefaultScope = REPO_PATTERN.test(defaultScope);
  const repositories: Record<string, RepositorySettings> = { ...defaults.repositories };
  for (const [repo, settings] of Object.entries(table(data.repos))) {
    const { personal_code_paths: paths, working_directory: directory } = table(settings);
    if (!Array.isArray(paths) && typeof directory !== "string") continue;
    const key = repo.toLowerCase();
    const isDefault = key === defaultScope;
    const below = defaults.repositories[key];
    repositories[key] = {
      personalCodePaths: Array.isArray(paths)
        ? stringList(paths)
        : isDefault && legacyPaths.length
          ? legacyPaths
          : (below?.personalCodePaths ?? []),
      workingDirectory: str(directory, below?.workingDirectory ?? ""),
    };
  }
  if (hasDefaultScope && legacyPaths.length) {
    repositories[defaultScope] ??= { personalCodePaths: legacyPaths, workingDirectory: "" };
  }
  const sandbox: unknown = agent.sandbox_mode;
  const timeout = agent.permission_panel_timeout;
  const window: Record<string, unknown> = table(data.window);
  const tools: Record<string, unknown> = table(data.tools);
  const motion: unknown = data.prefers_reduced_motion;
  const listWidth: number | undefined = wholeNumber(window.list_width);
  const reviewers = checked(() => parseReviewers(data), []);
  return {
    agentPlatform:
      data.agent_platform === undefined && agent.kind === undefined
        ? defaults.agentPlatform
        : checked(() => parsePlatform(data.agent_platform, agent.kind), defaults.agentPlatform),
    codex: parsePlatformConfig(data.codex, {
      path: str(tools.codex_path, defaults.codex.path),
      model: str(data.model, str(agent.model, defaults.codex.model)),
      reasoningEffort: str(data.reasoning, str(agent.reasoning_effort, defaults.codex.reasoningEffort)),
    }),
    claude: parsePlatformConfig(data.claude, defaults.claude),
    githubAdapter:
      data.github_adapter === undefined
        ? defaults.githubAdapter
        : checked(() => parseGitHubAdapter(data.github_adapter), defaults.githubAdapter),
    // A scope that lists reviewers replaces the base's list for that scope.
    reviewAgents: [
      ...defaults.reviewAgents.filter(({ repo }) => !reviewers.some((reviewer) => reviewer.repo === repo)),
      ...reviewers,
    ],
    autoApprove: bool(agent.auto_approve, defaults.autoApprove),
    permissionPanelTimeout:
      typeof timeout === "number" && Number.isInteger(timeout) && timeout >= 0 && timeout <= 2_147_483
        ? timeout
        : defaults.permissionPanelTimeout,
    ...checked(
      () =>
        reviewerLimits(
          agent.reviewer_soft_limit ??
            Math.min(
              defaults.reviewerSoftLimit,
              typeof agent.reviewer_hard_limit === "number"
                ? agent.reviewer_hard_limit
                : defaults.reviewerHardLimit,
            ),
          agent.reviewer_hard_limit ?? defaults.reviewerHardLimit,
        ),
      { reviewerSoftLimit: defaults.reviewerSoftLimit, reviewerHardLimit: defaults.reviewerHardLimit },
    ),
    defaultRepo,
    theme: data.theme === toThemePreference(data.theme) ? toThemePreference(data.theme) : defaults.theme,
    cursor: isCursorPreference(data.cursor) ? data.cursor : defaults.cursor,
    showDone: bool(data.show_done, defaults.showDone),
    pollIntervalSeconds:
      typeof poll === "number" && Number.isFinite(poll)
        ? Math.min(MAX_POLL_SECONDS, Math.max(MIN_POLL_SECONDS, Math.round(poll)))
        : defaults.pollIntervalSeconds,
    // An empty or, with no base, unrecognized value never deletes anything.
    deleteAfterDays: isDeleteAfterDays(days)
      ? days
      : days === undefined || (base && days !== "")
        ? defaults.deleteAfterDays
        : 0,
    repositories,
    patchPreviewBytes: isPatchLimit(agent.max_patch_preview_bytes)
      ? agent.max_patch_preview_bytes
      : defaults.patchPreviewBytes,
    patchPreviewLines: isPatchLimit(agent.max_patch_preview_lines)
      ? agent.max_patch_preview_lines
      : defaults.patchPreviewLines,
    maxPatchApiCalls: isPatchLimit(agent.max_patch_api_calls)
      ? agent.max_patch_api_calls
      : defaults.maxPatchApiCalls,
    patchTempDirectory: str(agent.patch_temp_directory, defaults.patchTempDirectory).trim(),
    unassignedPersonalCodePaths: hasDefaultScope
      ? []
      : legacyPaths.length
        ? legacyPaths
        : defaults.unassignedPersonalCodePaths,
    reviewerLogin: str(data.reviewer_login, defaults.reviewerLogin),
    // An empty string follows the OS, as does anything else but a boolean when there is no base.
    prefersReducedMotion:
      motion === "" ? undefined : typeof motion === "boolean" ? motion : defaults.prefersReducedMotion,
    window: {
      listWidth: listWidth === undefined ? defaults.window.listWidth : Math.max(MIN_LIST_WIDTH, listWidth),
      width: wholeNumber(window.width) ?? defaults.window.width,
      height: wholeNumber(window.height) ?? defaults.window.height,
      x: wholeNumber(window.x) ?? defaults.window.x,
      y: wholeNumber(window.y) ?? defaults.window.y,
      maximized: bool(window.maximized, defaults.window.maximized),
    },
    agent: {
      sandboxMode:
        sandbox === "read-only" || sandbox === "workspace-write" || sandbox === "danger-full-access"
          ? sandbox
          : defaults.agent.sandboxMode,
      networkAccess: bool(agent.network_access, defaults.agent.networkAccess),
      maxToolCalls:
        agent.max_tool_calls === undefined
          ? defaults.agent.maxToolCalls
          : checked(() => toolCallLimit(agent.max_tool_calls), defaults.agent.maxToolCalls),
      githubToken: str(agent.github_token, defaults.agent.githubToken),
    },
    tools: { ghPath: str(tools.gh_path, defaults.tools.ghPath) },
  };
}

function tomlValue(value: string | number | string[]): string {
  return stringify({ v: value }).replace(/^v = /, "").trim();
}

function windowBoundsToml(window: WindowConfig): string {
  const keys = ["width", "height", "x", "y"] as const;
  return keys
    .filter((key) => window[key] !== undefined)
    .map((key) => `${key} = ${window[key]}\n`)
    .join("");
}

function platformToml({ path, model, reasoningEffort }: PlatformConfig): string {
  return `path = ${tomlValue(path)}\nmodel = ${tomlValue(model)}\nreasoning = ${tomlValue(reasoningEffort)}`;
}

/**
 * Renders a configuration as a commented TOML document.
 *
 * Key documentation comments are regenerated on every write; comments the user added by hand
 * are not preserved.
 *
 * @param config Configuration to write.
 * @returns TOML text that `parseConfig` reads back to an equal configuration.
 */
export function renderConfig(config: AppConfig): string {
  const legacyPaths = config.unassignedPersonalCodePaths.length
    ? `\n# Legacy paths awaiting assignment to a repository table.\npersonal_code_paths = ${tomlValue(config.unassignedPersonalCodePaths)}\n`
    : "";
  const repositories = Object.entries(config.repositories).map(
    ([repo, { personalCodePaths, workingDirectory }]) =>
      `[repos.${tomlValue(repo)}]\npersonal_code_paths = ${tomlValue(personalCodePaths)}\nworking_directory = ${tomlValue(workingDirectory)}\n`,
  );
  return `# ReviewBuddy preferences. Hand-editable; ReviewBuddy rewrites this file when you change
# preferences in the app or approve an agent config proposal.

# Program that reviews PRs: "codex" or "claude", which run your own CLI and login. Restart to apply.
agent_platform = ${tomlValue(config.agentPlatform)}

# How to reach GitHub: "gh", or "claude-cloud" in a Claude Code cloud session, whose proxy refuses
# GraphQL. Restart to apply.
github_adapter = ${tomlValue(config.githubAdapter)}

# Repository used when you add a bare PR number, e.g. "kimballa/review-buddy".
default_repo = ${tomlValue(config.defaultRepo)}

# "system" follows the OS appearance; "light" or "dark" force a theme.
theme = ${tomlValue(config.theme)}
# Composer text cursor: "bar", "block", or "underscore".
cursor = ${tomlValue(config.cursor)}
# Show the Done section in the review queue.
show_done = ${config.showDone}

# Seconds between GitHub polls of each PR in an active section (minimum 15).
poll_interval_seconds = ${config.pollIntervalSeconds}
# Days before Done or untracked PRs, and archived conversations, are permanently deleted,
# along with their agent threads.
# 0 (or "") keeps them forever.
delete_after_days = ${config.deleteAfterDays}
${legacyPaths}
# GitHub login whose review threads are counted; empty uses the account gh is signed in as.
reviewer_login = ${tomlValue(config.reviewerLogin)}

# Animations: true turns them off, false keeps them on even when the OS asks to reduce motion.
# Leave it commented out (or set it to "") to follow the OS setting.
${config.prefersReducedMotion === undefined ? "# prefers_reduced_motion = true" : `prefers_reduced_motion = ${config.prefersReducedMotion}`}

[window]
# Queue column width in pixels (minimum 220; at most 40% of the window). Drag the divider to change it.
list_width = ${config.window.listWidth}
# Normal window size and screen position in pixels, saved as you resize or move the window.
# Delete them to reset; they are ignored when too small or mostly off the connected displays.
${windowBoundsToml(config.window)}maximized = ${config.window.maximized}

# Settings for each agent platform. An empty path finds the CLI on your login shell's PATH, and needs a
# restart to apply. Empty model and reasoning use the CLI's defaults.
[codex]
${platformToml(config.codex)}

[claude]
${platformToml(config.claude)}

# Settings for whichever platform is active.
[agent]
# Approve eligible issue changes and reviewer launches automatically.
auto_approve = ${config.autoApprove}
# Seconds to wait for a permission decision before denying. Set to 0 to wait indefinitely.
permission_panel_timeout = ${config.permissionPanelTimeout}
# ReviewBuddy-managed specialist launches per turn. Auto asks beyond the soft limit.
reviewer_soft_limit = ${config.reviewerSoftLimit}
reviewer_hard_limit = ${config.reviewerHardLimit}
# Inline patch preview limits. The full patch is available as a local file when either limit is reached.
max_patch_preview_bytes = ${config.patchPreviewBytes}
max_patch_preview_lines = ${config.patchPreviewLines}
# Maximum GitHub requests used to reconstruct an unavailable patch.
max_patch_api_calls = ${config.maxPatchApiCalls}
# Per-turn agent tool budget. Empty is uncapped and zero disables tools.
max_tool_calls = ${tomlValue(config.agent.maxToolCalls ?? "")}
# Absolute parent directory for temporary patches. Empty uses the OS temp directory.
patch_temp_directory = ${tomlValue(config.patchTempDirectory)}
# Agent sandbox: "read-only" (default), "workspace-write", or "danger-full-access".
# ReviewBuddy fetches patches itself, so the agent needs neither writes nor network by default.
sandbox_mode = ${tomlValue(config.agent.sandboxMode)}
# Opt in to network for agent commands such as gh (takes effect with "workspace-write").
# PR text can carry prompt injection; see the README before enabling.
network_access = ${config.agent.networkAccess}
# Optional GH_TOKEN for the agent instead of your own gh login. Use a read-only fine-grained token.
github_token = ${tomlValue(config.agent.githubToken)}

[tools]
# Full path to the gh binary, e.g. "/opt/homebrew/bin/gh". Empty finds it on your login shell's PATH.
# Restart to apply.
gh_path = ${tomlValue(config.tools.ghPath)}
${[...repositories, renderReviewers(config.reviewAgents)].filter(Boolean).join("\n")}
`;
}

export function checkoutPath(checkout: string, runtime: string): string {
  return checkout.startsWith("~/") ? join(homedir(), checkout.slice(2)) : resolve(runtime, checkout);
}

export function requireCanonicalCheckout(path: string, target: string): void {
  if (path !== target)
    throw new Error(
      `Repository checkout ${path} resolves to a different directory. If you trust the target, enter ${target} in Settings → Edit config → Repositories → Working directory.`,
    );
}

/** A proposal authorizes the exact checkout shown in its approval card. */
export function canonicalCheckout(path: string): string {
  try {
    const canonical = realpathSync(path);
    if (statSync(canonical).isDirectory()) return canonical;
  } catch {
    /* Report the submitted path without platform-specific errors. */
  }
  throw new Error("Checkout must be an existing, accessible directory: " + path);
}

/**
 * Returns a copy of the configuration with one agent-proposable key changed.
 *
 * @param config Current configuration; not mutated.
 * @param key Key to change.
 * @param value New value, already validated for the key by the directive parser.
 * @param repo Originating repository for a personal code paths proposal.
 * @returns Updated configuration.
 */
export function applyConfigChange(
  config: AppConfig,
  key: ProposableConfigKey,
  value: ConfigProposal["value"],
  repo?: string,
): AppConfig {
  switch (key) {
    case "working_directory": {
      if (
        typeof value !== "object" ||
        !("path" in value) ||
        !isAbsolute(value.path) ||
        !REPO_PATTERN.test(value.repo)
      )
        throw new Error("Specify a repository and absolute working directory.");
      if (canonicalCheckout(value.path) !== value.path)
        throw new Error("Checkout target changed. Request a new proposal for the canonical directory.");
      const target = value.repo.toLowerCase();
      return {
        ...config,
        repositories: {
          ...config.repositories,
          [target]: {
            personalCodePaths: config.repositories[target]?.personalCodePaths ?? [],
            workingDirectory: value.path,
          },
        },
      };
    }
    case "add_reviewer": {
      if (typeof value !== "object" || !("instruction" in value) || !REPO_PATTERN.test(value.repo))
        throw new Error("Specify a repository and reviewer.");
      const [candidate] = validateReviewers([value]);
      // TOML may have committed before SQLite recorded the decision.
      if (
        config.reviewAgents.some(
          (existing) =>
            existing.repo === candidate.repo &&
            existing.name === candidate.name &&
            existing.trigger === candidate.trigger &&
            existing.instruction === candidate.instruction &&
            (["codex", "claude"] as const).every(
              (platform) =>
                existing[platform].model === candidate[platform].model &&
                existing[platform].reasoning === candidate[platform].reasoning,
            ),
        )
      )
        return config;
      return { ...config, reviewAgents: validateReviewers([...config.reviewAgents, candidate]) };
    }
    case "memory":
      throw new Error("Memories are saved as files.");
    case "default_repo":
      return { ...config, defaultRepo: String(value) };
    case "poll_interval_seconds":
      return applySettings(config, { pollIntervalSeconds: value });
    case "personal_code_paths": {
      if (!repo || !REPO_PATTERN.test(repo)) throw new Error("The proposal needs an originating repository.");
      const key = repo.toLowerCase();
      return {
        ...config,
        repositories: {
          ...config.repositories,
          [key]: {
            personalCodePaths: Array.isArray(value) ? [...value] : [String(value)],
            workingDirectory: config.repositories[key]?.workingDirectory ?? "",
          },
        },
      };
    }
  }
}

export function settingsView(
  config: AppConfig,
  trackedRepos: string[],
  runningPlatform: SettingsView["runningPlatform"] = config.agentPlatform,
): SettingsView {
  const { agent, tools, repositories } = config;
  const knownRepos = new Set(
    [config.defaultRepo, ...trackedRepos, ...config.reviewAgents.map(({ repo }) => repo)]
      .map((repo) => repo.trim().toLowerCase())
      .filter((repo) => REPO_PATTERN.test(repo)),
  );
  return {
    cursor: config.cursor,
    theme: config.theme,
    prefersReducedMotion: config.prefersReducedMotion ?? null,
    defaultRepo: config.defaultRepo,
    pollIntervalSeconds: config.pollIntervalSeconds,
    deleteAfterDays: config.deleteAfterDays,
    patchPreviewBytes: config.patchPreviewBytes,
    patchPreviewLines: config.patchPreviewLines,
    maxPatchApiCalls: config.maxPatchApiCalls,
    maxToolCalls: agent.maxToolCalls ?? null,
    patchTempDirectory: config.patchTempDirectory,
    defaultPatchTempDirectory: tmpdir(),
    autoApprove: config.autoApprove,
    reviewerSoftLimit: config.reviewerSoftLimit,
    reviewerHardLimit: config.reviewerHardLimit,
    reviewerLogin: config.reviewerLogin,
    runningPlatform,
    // The file's own choice. An unreadable one never gets this far.
    agentPlatform: config.agentPlatform === "unknown" ? "codex" : config.agentPlatform,
    codexPath: config.codex.path,
    codexModel: config.codex.model,
    codexReasoningEffort: config.codex.reasoningEffort,
    claudePath: config.claude.path,
    claudeModel: config.claude.model,
    claudeReasoningEffort: config.claude.reasoningEffort,
    sandboxMode: agent.sandboxMode,
    networkAccess: agent.networkAccess,
    hasGithubToken: !!agent.githubToken,
    ghPath: tools.ghPath,
    repositories,
    knownRepos: [...knownRepos].sort(),
  };
}

export function applySettings(config: AppConfig, value: unknown, baseline: AppConfig = config): AppConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid settings.");
  const fields = table(value);
  const expected = settingsView(baseline, []);
  const current = settingsView(config, []);
  const conflict = "Config changed on disk. Check the current values and try again.";
  const editable: (keyof SettingsFields)[] = [
    "cursor",
    "theme",
    "prefersReducedMotion",
    "defaultRepo",
    "pollIntervalSeconds",
    "deleteAfterDays",
    "patchPreviewBytes",
    "patchPreviewLines",
    "maxPatchApiCalls",
    "maxToolCalls",
    "patchTempDirectory",
    "autoApprove",
    "reviewerSoftLimit",
    "reviewerHardLimit",
    "reviewerLogin",
    "agentPlatform",
    "codexPath",
    "codexModel",
    "codexReasoningEffort",
    "claudePath",
    "claudeModel",
    "claudeReasoningEffort",
    "sandboxMode",
    "networkAccess",
    "ghPath",
  ];
  if (
    editable.some((key) => fields[key] !== undefined && current[key] !== expected[key]) ||
    (fields.githubToken !== undefined && baseline.agent.githubToken !== config.agent.githubToken)
  )
    throw new Error(conflict);
  function editedText(key: string, label: string, current: string): string {
    const field = fields[key];
    if (field === undefined) return current;
    if (typeof field !== "string") throw new Error(label + " must be text.");
    return field.trim();
  }
  const defaultRepo = editedText("defaultRepo", "Default repository", config.defaultRepo);
  const patchTempDirectory = editedText(
    "patchTempDirectory",
    "Patch temp directory",
    config.patchTempDirectory,
  );
  if (patchTempDirectory && !isAbsolute(patchTempDirectory)) {
    throw new Error("Enter an absolute patch temp directory.");
  }
  if (fields.defaultRepo !== undefined && defaultRepo && !REPO_PATTERN.test(defaultRepo)) {
    throw new Error("Enter the default repository as owner/repo.");
  }
  const { cursor, theme, prefersReducedMotion, pollIntervalSeconds, sandboxMode, networkAccess } = fields;
  if (cursor !== undefined && !isCursorPreference(cursor)) throw new Error("Choose a valid cursor.");
  if (theme !== undefined && theme !== toThemePreference(theme)) throw new Error("Choose a valid theme.");
  if (
    prefersReducedMotion !== undefined &&
    prefersReducedMotion !== null &&
    typeof prefersReducedMotion !== "boolean"
  ) {
    throw new Error("Choose a valid motion preference.");
  }
  if (pollIntervalSeconds !== undefined && !isPollInterval(pollIntervalSeconds)) {
    throw new Error("Enter a whole poll interval between 15 and 86,400 seconds (24 hours).");
  }
  const { deleteAfterDays } = fields;
  if (deleteAfterDays !== undefined && deleteAfterDays !== null && !isDeleteAfterDays(deleteAfterDays)) {
    throw new Error("Enter a whole number of days to keep finished work, or 0 to keep it forever.");
  }
  const { patchPreviewBytes, patchPreviewLines, maxPatchApiCalls } = fields;
  if (
    (patchPreviewBytes !== undefined && !isPatchLimit(patchPreviewBytes)) ||
    (patchPreviewLines !== undefined && !isPatchLimit(patchPreviewLines))
  ) {
    throw new Error("Enter positive whole numbers for both patch preview limits.");
  }
  if (maxPatchApiCalls !== undefined && !isPatchLimit(maxPatchApiCalls)) {
    throw new Error("Enter a positive whole number for max patch API calls.");
  }
  if (fields.autoApprove !== undefined && typeof fields.autoApprove !== "boolean")
    throw new Error("Choose a valid Auto mode setting.");
  if (
    sandboxMode !== undefined &&
    sandboxMode !== "read-only" &&
    sandboxMode !== "workspace-write" &&
    sandboxMode !== "danger-full-access"
  ) {
    throw new Error("Choose a valid sandbox mode.");
  }
  if (networkAccess !== undefined && typeof networkAccess !== "boolean")
    throw new Error("Choose a valid network access setting.");

  const repositories = { ...config.repositories };
  if (fields.repositories !== undefined) {
    if (
      !fields.repositories ||
      typeof fields.repositories !== "object" ||
      Array.isArray(fields.repositories)
    ) {
      throw new Error("Invalid repositories.");
    }
    for (const [repo, settings] of Object.entries(table(fields.repositories))) {
      if (!REPO_PATTERN.test(repo)) throw new Error("Enter repositories as owner/repo.");
      const key = repo.toLowerCase();
      if (JSON.stringify(current.repositories[key]) !== JSON.stringify(expected.repositories[key])) {
        throw new Error(conflict);
      }
      if (settings === null) {
        delete repositories[key];
        continue;
      }
      const { personalCodePaths, workingDirectory } = table(settings);
      if (
        !Array.isArray(personalCodePaths) ||
        personalCodePaths.some((path: unknown) => typeof path !== "string")
      ) {
        throw new Error("Enter one personal code path per line.");
      }
      if (typeof workingDirectory !== "string") throw new Error("Working directory must be text.");
      const directory = workingDirectory.trim();
      if (directory && directory !== current.repositories[key]?.workingDirectory) {
        const path = checkoutPath(directory, process.cwd());
        requireCanonicalCheckout(path, canonicalCheckout(path));
      }
      repositories[key] = {
        personalCodePaths: personalCodePaths.map((path: string) => path.trim()).filter(Boolean),
        workingDirectory: directory,
      };
    }
  }

  return {
    ...config,
    cursor: cursor ?? config.cursor,
    theme: theme === undefined ? config.theme : toThemePreference(theme),
    prefersReducedMotion:
      prefersReducedMotion === undefined ? config.prefersReducedMotion : (prefersReducedMotion ?? undefined),
    defaultRepo,
    pollIntervalSeconds: pollIntervalSeconds ?? config.pollIntervalSeconds,
    deleteAfterDays: deleteAfterDays === undefined ? config.deleteAfterDays : (deleteAfterDays ?? 0),
    patchPreviewBytes: patchPreviewBytes ?? config.patchPreviewBytes,
    patchPreviewLines: patchPreviewLines ?? config.patchPreviewLines,
    maxPatchApiCalls: maxPatchApiCalls ?? config.maxPatchApiCalls,
    patchTempDirectory,
    autoApprove: fields.autoApprove ?? config.autoApprove,
    ...reviewerLimits(
      fields.reviewerSoftLimit === undefined ? config.reviewerSoftLimit : fields.reviewerSoftLimit,
      fields.reviewerHardLimit === undefined ? config.reviewerHardLimit : fields.reviewerHardLimit,
    ),
    reviewerLogin: editedText("reviewerLogin", "Reviewer login", config.reviewerLogin),
    repositories,
    agent: {
      ...config.agent,
      sandboxMode: sandboxMode ?? config.agent.sandboxMode,
      networkAccess: networkAccess ?? config.agent.networkAccess,
      maxToolCalls:
        fields.maxToolCalls === undefined ? config.agent.maxToolCalls : toolCallLimit(fields.maxToolCalls),
      githubToken: editedText("githubToken", "GitHub token", config.agent.githubToken),
    },
    agentPlatform:
      fields.agentPlatform === undefined
        ? config.agentPlatform
        : parsePlatform(fields.agentPlatform, undefined),
    claude: {
      path: editedText("claudePath", "Claude path", config.claude.path),
      model: editedText("claudeModel", "Claude model", config.claude.model),
      reasoningEffort: editedText(
        "claudeReasoningEffort",
        "Claude reasoning level",
        config.claude.reasoningEffort,
      ),
    },
    codex: {
      path: editedText("codexPath", "Codex path", config.codex.path),
      model: editedText("codexModel", "Codex model", config.codex.model),
      reasoningEffort: editedText(
        "codexReasoningEffort",
        "Codex reasoning level",
        config.codex.reasoningEffort,
      ),
    },
    tools: { ghPath: editedText("ghPath", "gh path", config.tools.ghPath) },
  };
}

/** Settings which affect the executables or the agent's isolation. */
export function executionSettings(config: AppConfig): string {
  return JSON.stringify([
    config.tools.ghPath,
    config.githubAdapter,
    config.agentPlatform,
    config.codex.path,
    config.claude.path,
    config.agent.sandboxMode,
    config.agent.networkAccess,
  ]);
}

function restrictConfigPermissions(fd: number): void {
  if (fstatSync(fd).mode & 0o077) fchmodSync(fd, 0o600);
}

/** Finds the file behind the links, including a target that has yet to be created. */
function resolveConfigPath(path: string): { path: string; exists: boolean } {
  const visited = new Set<string>();
  for (let candidate = path; ;) {
    if (candidate.endsWith("/") || candidate.endsWith(sep)) {
      throw new Error("Config file path ends with a directory separator.");
    }
    const entry = lstatSync(candidate, { throwIfNoEntry: false });
    if (!entry?.isSymbolicLink()) return { path: candidate, exists: entry !== undefined };
    const directory = realpathSync.native(dirname(candidate));
    const destination = join(directory, basename(candidate));
    if (visited.has(destination)) throw new Error("Config path contains a symbolic link loop.");
    visited.add(destination);
    const target = readlinkSync(destination);
    candidate = isAbsolute(target) ? target : `${directory}${sep}${target}`;
  }
}

/** Reads and writes the config file at a fixed path. */
export class ConfigFile {
  /** Absolute path of the TOML file. */
  readonly path: string;
  /** Why the config could not be loaded, or empty when it was valid or absent. */
  loadError: string = "";

  /**
   * Creates a handle for a config file.
   *
   * @param path Absolute path of the TOML file; its directory is created on first write.
   */
  constructor(path: string) {
    this.path = path;
  }

  /**
   * Loads the configuration, writing a commented default file when none exists.
   *
   * @returns The configuration; defaults (with `loadError` set) when loading fails. A file that could
   *   not be read leaves the platform `unknown`.
   */
  load(): AppConfig {
    try {
      const config = this.readExisting();
      if (config) {
        log.info("config", `loaded ${this.path}`);
        return config;
      }
      const defaults = defaultConfig();
      this.save(defaults);
      log.info("config", `created default config ${this.path}`);
      return defaults;
    } catch (error: unknown) {
      const agentPlatform = this.loadError ? "unknown" : "codex";
      this.loadError ||= `Could not create the config file at ${this.path}.`;
      log.error("config", `ignoring invalid config ${this.path}; using defaults and refusing to save`, error);
      return { ...defaultConfig(), agentPlatform };
    }
  }

  /** With a `base`, lays this file over it; the file must exist and is left as it is. */
  read(base?: AppConfig): AppConfig {
    const config = this.readExisting(base);
    if (!config && base) throw new Error(`There is no config file at ${this.path}.`);
    return config ?? defaultConfig();
  }

  private readExisting(base?: AppConfig): AppConfig | undefined {
    this.loadError = "";
    let contents: string;
    try {
      const resolved = resolveConfigPath(this.path);
      if (!resolved.exists) return undefined;
      const fd = openSync(resolved.path, "r");
      try {
        if (!base) restrictConfigPermissions(fd);
        contents = readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    } catch {
      this.loadError = `Could not read or secure the config file at ${this.path}.`;
      throw new Error(this.loadError);
    }
    try {
      return parseConfig(contents, base);
    } catch (error: unknown) {
      // TOML parser diagnostics can include literal values from the file.
      const problem = error instanceof ConfigValueError ? `: ${error.message}` : " is not valid TOML.";
      this.loadError = `${this.path}${problem} Use Edit file to fix it before saving changes.`;
      // eslint-disable-next-line preserve-caught-error -- The log prints causes, and this one can hold secrets.
      throw new Error(this.loadError);
    }
  }

  /**
   * Re-reads the file, applies a change, and writes the result, so hand edits made while the app
   * runs are kept and only the changed keys differ.
   *
   * @param change Returns the updated configuration given the freshly read one.
   * @returns The configuration that was written.
   * @throws Error when the file exists but is not valid TOML; the file is left untouched.
   */
  update(change: (fresh: AppConfig) => AppConfig): AppConfig {
    const fresh: AppConfig = this.read();
    const next: AppConfig = change(fresh);
    this.save(next);
    return next;
  }

  /**
   * Writes the configuration as a whole; prefer `update` for changes to an existing file.
   *
   * @param config Configuration to persist.
   */
  save(config: AppConfig): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const { path: destination } = resolveConfigPath(this.path);
    const contents = renderConfig(config);
    const directory = realpathSync.native(dirname(destination));
    const replacement = join(directory, `.reviewbuddy-config-${randomUUID()}.tmp`);
    const fd = openSync(replacement, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, contents, "utf8");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(replacement, destination);
    } catch (error: unknown) {
      try {
        rmSync(replacement, { force: true });
      } catch (cleanupError: unknown) {
        log.error("config", "could not remove the temporary config file", cleanupError);
      }
      throw error;
    }
  }
}

export function validateReviewers(value: unknown): Reviewer[] {
  if (!Array.isArray(value)) throw new Error("Expected a list of review agents.");
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    const row = table(item);
    if (typeof row.repo !== "string") throw new Error("Specify a repository or leave it blank.");
    const repo = row.repo.trim().toLowerCase();
    if (repo && !REPO_PATTERN.test(repo)) throw new Error("Repository must be owner/repo.");
    const name = str(row.name, "").trim();
    const trigger = str(row.trigger, "").trim();
    const instruction = str(row.instruction, "").trim();
    if (!name || !trigger || !instruction)
      throw new Error("Each reviewer needs a name, trigger and instruction.");
    const key = repo + ":" + name;
    if (seen.has(key)) throw new Error("Duplicate reviewer in the same scope: " + name);
    seen.add(key);
    // `model` and `reasoning` directly on the reviewer predate the choice of platform.
    const codex = reviewerModel(row.codex, row);
    return { repo, name, trigger, instruction, codex, claude: reviewerModel(row.claude) };
  });
}

function reviewerModel(value: unknown, legacy: Record<string, unknown> = {}): ReviewerModel {
  const { model, reasoning } = table(value);
  return {
    model: str(model, str(legacy.model, "")).trim(),
    reasoning: str(reasoning, str(legacy.reasoning, "")).trim(),
  };
}

function parseReviewers(data: Record<string, unknown>): Reviewer[] {
  const rows: unknown[] = [];
  function collect(repo: string, agents: unknown): void {
    if (agents === undefined) return;
    if (!Array.isArray(agents)) throw new Error("review_agents must be an array of tables.");
    for (const agent of agents) rows.push({ ...table(agent), repo });
  }
  collect("", data.review_agents);
  for (const [repo, settings] of Object.entries(table(data.repos))) {
    if (!REPO_PATTERN.test(repo)) throw new Error("Expected a repository like owner/repo.");
    collect(repo, table(settings).review_agents);
  }
  return validateReviewers(rows);
}

function renderReviewers(agents: Reviewer[]): string {
  return agents
    .map(({ repo, codex, claude, ...reviewer }) => {
      const prefix = repo ? 'repos."' + repo + '".' : "";
      const overrides = Object.entries({
        "codex.model": codex.model,
        "codex.reasoning": codex.reasoning,
        "claude.model": claude.model,
        "claude.reasoning": claude.reasoning,
      }).flatMap(([key, value]) => (value ? [`${key} = ${tomlValue(value)}\n`] : []));
      return "[[" + prefix + "review_agents]]\n" + stringify(reviewer) + overrides.join("");
    })
    .join("\n");
}

export function reviewersFor(agents: Reviewer[], repo: string): Reviewer[] {
  const selected = new Map<string, Reviewer>();
  for (const scope of ["", repo.toLowerCase()]) {
    for (const agent of agents) if (agent.repo === scope) selected.set(agent.name, agent);
  }
  return [...selected.values()];
}
