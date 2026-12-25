// What Claude may do in a review turn. Claude's sandbox covers only shell commands and its other tools
// follow the user's own permission rules, so ReviewBuddy decides every call itself.

import type { Options, PermissionResult, ResolvedSettings } from "@anthropic-ai/claude-agent-sdk";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import type { AgentTurnSettings } from "../config";
import { claudeHome } from "../skillFiles";
import { findOnPath } from "../toolPaths";
import { containsPath } from "./checkout";

/** ReviewBuddy's in-process tools. The user may have registered its external server as `reviewbuddy`. */
export const TOOL_SERVER = "reviewbuddy_internal";
/** The runtime directory is loaded as this plugin, so no other skill can take a built-in skill's name. */
export const SKILL_PLUGIN = "reviewbuddy";

const READ_TOOLS = ["Read", "Grep", "Glob"];
const WRITE_TOOLS = ["Edit", "Write"];
const REVIEW_TOOLS = [...READ_TOOLS, "Bash", "Skill", "ToolSearch"];

/** Runtime files that configure Claude itself. Changing one could affect a later turn. */
const PROTECTED_RUNTIME = [
  ".claude",
  ".claude-plugin",
  ".agents",
  ".mcp.json",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
];

/** Directories a turn may use. All are resolved, so a symlink cannot lead out of them. */
export interface ClaudeDirectories {
  runtime: string;
  checkout?: string;
  patches: string[];
  /** Enabled personal and plugin skill folders. */
  skills: string[];
}

export type ToolDecision =
  | { behavior: "allow"; input?: Record<string, unknown> }
  /** Needs the user's approval in ReviewBuddy. */
  | { behavior: "ask"; path: string; input: Record<string, unknown> }
  | { behavior: "deny"; reason: string }
  /** Leaves the call to the user's own Claude permission rules. */
  | { behavior: "defer" };

const deny = (reason: string): ToolDecision => ({ behavior: "deny", reason });

/** Resolves symlinks in the part of a path that exists, so a missing file is still judged by its folder. */
async function resolved(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(await resolved(parent), basename(path));
  }
}

/** Resolves the way Claude's tools do, and returns the path to use in place of the one given. */
function toolPath(value: unknown, runtime: string): Promise<string> {
  const path = typeof value === "string" && value ? value : ".";
  const expanded = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
  return resolved(resolve(runtime, expanded));
}

/**
 * Decides one tool call in a sandboxed turn.
 *
 * @param tool Claude's tool name.
 * @param input Arguments Claude gave.
 * @param directories Directories the turn may use.
 * @param settings The turn's sandbox settings.
 * @param builtInSkills Names of ReviewBuddy's own skills.
 * @param shellProblem Why shell commands cannot be held in the sandbox, if they cannot.
 */
export async function decideTool(
  tool: string,
  input: Record<string, unknown>,
  directories: ClaudeDirectories,
  settings: AgentTurnSettings,
  builtInSkills: ReadonlySet<string>,
  shellProblem?: string,
): Promise<ToolDecision> {
  const { runtime, checkout, patches, skills } = directories;
  if (tool.startsWith(`mcp__${TOOL_SERVER}__`) || tool === "ToolSearch" || tool === "StructuredOutput")
    return { behavior: "allow" };
  if (tool.startsWith("mcp__")) return { behavior: "defer" };
  if (tool === "Skill") return { behavior: "allow", input: builtInSkill(input, builtInSkills) };
  if (tool === "Bash") {
    if (shellProblem) return deny(shellProblem);
    return input.dangerouslyDisableSandbox
      ? deny("Shell commands must run in the sandbox during a review.")
      : { behavior: "allow" };
  }
  if (READ_TOOLS.includes(tool)) {
    const key = tool === "Read" ? "file_path" : "path";
    if (tool === "Glob" && !isPlainGlob(input.pattern))
      return deny("Put the directory in path, and use a pattern relative to it without `..`.");
    const path = await toolPath(input[key], runtime);
    const pinned = { ...input, [key]: path };
    const readable = [runtime, ...(checkout ? [checkout] : []), ...patches, ...skills];
    return readable.some((root) => containsPath(root, path))
      ? { behavior: "allow", input: pinned }
      : { behavior: "ask", path, input: pinned };
  }
  if (WRITE_TOOLS.includes(tool) && settings.sandboxMode === "workspace-write") {
    const path = await toolPath(input.file_path, runtime);
    if (
      containsPath(runtime, path) &&
      !(checkout && containsPath(checkout, path)) &&
      !PROTECTED_RUNTIME.some((name) => containsPath(join(runtime, name), path))
    )
      return { behavior: "allow", input: { ...input, file_path: path } };
    return deny(`Only files in ${runtime} can be changed during a review.`);
  }
  return deny(`${tool} is not available during a review.`);
}

/** A pattern that cannot name anything outside the directory it is applied to. */
function isPlainGlob(pattern: unknown): boolean {
  return (
    typeof pattern === "string" && !isAbsolute(pattern) && !pattern.startsWith("~") && !pattern.includes("..")
  );
}

/** A plain name could mean a personal or checkout skill, but ReviewBuddy's own skill wins. */
export function builtInSkill(
  input: Record<string, unknown>,
  builtInSkills: ReadonlySet<string>,
): Record<string, unknown> | undefined {
  const { skill } = input;
  const name = typeof skill === "string" ? skill.replace(/^\//, "") : "";
  return builtInSkills.has(name) ? { ...input, skill: `${SKILL_PLUGIN}:${name}` } : undefined;
}

/** Sandbox entries that the user opened for their own sessions, which a review must close again. */
function userWrites({ effective }: ResolvedSettings): { paths: string[]; rules: string[] } {
  const isTemporary = (path: string): boolean =>
    ["/tmp", "/private/tmp"].some((root) => path === root || path.startsWith(root + "/"));
  return {
    // Every command saves its working directory in the temp folder, and fails if it cannot.
    paths: (effective.sandbox?.filesystem?.allowWrite ?? []).filter((path) => !isTemporary(path)),
    // The sandbox also takes writable paths from the allow rules of the editing tools.
    rules: (effective.permissions?.allow ?? []).filter((rule) => /^(Edit|Write)\(.+\)$/.test(rule)),
  };
}

/** Settings that ReviewBuddy adds as policy, so the user's own cannot loosen them. */
export const POLICY = { sandbox: { allowManagedExcludedCommandsOnly: true } } as const;

/** Commands that some settings still let out of the sandbox, despite {@link POLICY}. */
export function shellProblem({ effective, sources }: ResolvedSettings): string | undefined {
  const locked = effective.sandbox?.allowManagedExcludedCommandsOnly === true;
  const excluded = sources.some(
    ({ source, settings }) =>
      (!locked || source === "managed") && (settings.sandbox?.excludedCommands ?? []).length > 0,
  );
  return excluded
    ? "Shell commands are off because sandbox.excludedCommands in Claude's settings lets some run outside the sandbox."
    : undefined;
}

/** Folders that hold people's files, which a shell command may read only where a review needs to. */
function privateDirectories(): string[] {
  const home = homedir();
  const users = dirname(home);
  return [
    home,
    ...(users === parse(users).root ? [] : [users]),
    ...["/Users", "/home", "/root", "/Volumes", "/mnt", "/media"].filter(existsSync),
  ];
}

/**
 * Claude's own settings for a turn. They hold shell commands to the same limits as Codex's sandbox, and
 * {@link decideTool} covers the other tools.
 *
 * @param settings The turn's sandbox settings.
 * @param directories Directories the turn may use.
 * @param claude The Claude CLI.
 * @param user Settings the user's Claude would load.
 */
export async function claudeOptions(
  settings: AgentTurnSettings,
  directories: ClaudeDirectories,
  claude: string,
  user: ResolvedSettings,
): Promise<Partial<Options>> {
  const { runtime, checkout, patches, skills } = directories;
  const { sandboxMode, networkAccess } = settings;
  const shared = {
    additionalDirectories: [...(checkout ? [checkout] : []), ...patches],
    managedSettings: POLICY,
  };
  const base = {
    autoMemoryEnabled: false,
    // The user's registration of ReviewBuddy's external server would duplicate the internal tools.
    deniedMcpServers: [{ serverName: "reviewbuddy" }],
  };
  if (sandboxMode === "danger-full-access") {
    return {
      additionalDirectories: shared.additionalDirectories,
      tools: [...REVIEW_TOOLS, ...WRITE_TOOLS, "WebFetch", "WebSearch"],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      sandbox: { enabled: false },
      settings: base,
    };
  }
  const writable = sandboxMode === "workspace-write";
  const network = writable && networkAccess;
  const programs = await Promise.all(
    [claude, findOnPath("rg"), findOnPath("git"), network ? findOnPath("gh") : undefined].map(async (path) =>
      path ? [path, await resolved(path)] : [],
    ),
  );
  const writes = userWrites(user);
  return {
    ...shared,
    tools: writable ? [...REVIEW_TOOLS, ...WRITE_TOOLS] : REVIEW_TOOLS,
    permissionMode: "default",
    settings: { ...base, permissions: { deny: writes.rules } },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      network: network
        ? { allowedDomains: ["*"] }
        : { allowedDomains: [], deniedDomains: ["*"], strictAllowlist: true },
      filesystem: {
        denyRead: [...new Set([...privateDirectories(), dirname(runtime)])],
        allowRead: [
          runtime,
          ...shared.additionalDirectories,
          ...skills,
          join(claudeHome(process.env, homedir()), "plugins", "cache"),
          ...programs.flat(),
        ],
        // The runtime is Claude's working directory, which its sandbox makes writable.
        denyWrite: [
          ...(writable ? PROTECTED_RUNTIME.map((name) => join(runtime, name)) : [runtime]),
          ...shared.additionalDirectories,
          ...skills,
          ...writes.paths,
        ],
      },
    },
  };
}

/** Answer for a prompt that ReviewBuddy did not raise, such as one for a user's own MCP tool. */
export const NO_PROMPT: PermissionResult = {
  behavior: "deny",
  message: "Your Claude settings do not allow this tool, and ReviewBuddy cannot ask about it. Do not retry.",
};
