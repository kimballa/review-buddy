// Finds the gh, codex and claude programs, from the config file or on PATH.

import { accessSync, constants, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

/** Outcome of checking a configured tool path. */
export type ToolPathCheck =
  | {
      ok: true;
      /** Absolute executable path to use, or undefined to find the tool on PATH. */
      path: string | undefined;
    }
  | {
      ok: false;
      /** Why the configured path cannot be used, naming the config key. */
      error: string;
    };

/**
 * Checks a program's path from the config file.
 *
 * @param configured Value from the config; empty means "use PATH". A leading `~/` is expanded.
 * @param key Config key name for messages, e.g. `gh_path`.
 * @param home Home directory used to expand `~/`.
 * @returns The usable absolute path, or an error naming the key when it is not an executable file.
 */
export function checkToolPath(configured: string, key: string, home: string = homedir()): ToolPathCheck {
  const value: string = configured.trim();
  if (value === "") return { ok: true, path: undefined };
  const path: string = value === "~" || value.startsWith("~/") ? join(home, value.slice(1)) : value;
  const problem: string = `${key} = "${value}" in config.toml`;
  if (!isAbsolute(path)) return { ok: false, error: `${problem} must be an absolute path.` };
  try {
    if (!statSync(path).isFile()) return { ok: false, error: `${problem} is not a file.` };
    accessSync(path, constants.X_OK);
  } catch {
    return { ok: false, error: `${problem} is not an executable file.` };
  }
  return { ok: true, path };
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds the executable a bare command name would run.
 *
 * @param name Command name, e.g. `gh`.
 * @param pathEnv PATH value to search.
 * @returns The first executable file named `name` in a PATH directory, or undefined.
 */
export function findOnPath(name: string, pathEnv: string = process.env.PATH ?? ""): string | undefined {
  return pathEnv
    .split(delimiter)
    .filter((dir: string) => dir !== "")
    .map((dir: string) => join(dir, name))
    .find(isExecutableFile);
}

/** Which Codex CLI the agent runs, and why. */
export type CodexResolution =
  | {
      ok: true;
      /** Executable used to launch Codex App Server. */
      path: string;
      source: "config" | "path" | "bundled";
    }
  | {
      ok: true;
      /** No executable found; the SDK falls back to its own platform package, if installed. */
      path: undefined;
      source: "sdk";
    }
  | {
      ok: false;
      /** Why the configured path cannot be used. */
      error: string;
    };

/**
 * Chooses the Codex CLI for the agent: `[codex] path`, `codex` on PATH, or the npm launcher
 * installed with the SDK in a source checkout.
 *
 * @param configured `[codex] path`; empty means "find it".
 * @param pathEnv PATH value to search (the login-shell PATH once it is applied).
 * @param home Home directory used to expand `~/` in `configured`.
 * @returns The executable and its source, or an error when the configured path is unusable.
 */
export function resolveCodexPath(
  configured: string,
  pathEnv: string = process.env.PATH ?? "",
  home: string = homedir(),
): CodexResolution {
  const check: ToolPathCheck = checkToolPath(configured, "[codex] path", home);
  if (!check.ok) return check;
  if (check.path) return { ok: true, path: check.path, source: "config" };
  const found: string | undefined = findOnPath("codex", pathEnv);
  if (found) return { ok: true, path: found, source: "path" };
  const bundled = bundledCodexPath();
  return bundled
    ? { ok: true, path: bundled, source: "bundled" }
    : { ok: true, path: undefined, source: "sdk" };
}

/**
 * Whether the user has a Codex CLI: `[codex] path`, or `codex` on PATH. The one installed with the SDK
 * does not count, since every source checkout has it. Package scripts such as `pnpm start` put it on
 * PATH, in `node_modules/.bin`.
 *
 * @param configured `[codex] path`; empty means "find it".
 * @param pathEnv PATH value to search.
 */
export function isCodexInstalled(configured: string, pathEnv: string = process.env.PATH ?? ""): boolean {
  const userPath = pathEnv
    .split(delimiter)
    .filter((dir) => !resolve(dir).endsWith(join("node_modules", ".bin")))
    .join(delimiter);
  const codex = resolveCodexPath(configured, userPath);
  return codex.ok && (codex.source === "config" || codex.source === "path");
}

function bundledCodexPath(): string | undefined {
  if (process.platform === "win32") return undefined;
  try {
    const manifest = createRequire(import.meta.url).resolve("@openai/codex/package.json");
    const launcher = join(dirname(manifest), "bin", "codex.js");
    return isExecutableFile(launcher) ? launcher : undefined;
  } catch {
    return undefined;
  }
}

/** Turn error shown when no Codex CLI can be found. */
export const CODEX_MISSING_MESSAGE: string =
  "the Codex CLI was not found. Install it (`npm install -g @openai/codex` or `brew install codex`) " +
  "and run `codex login`, or set `[codex] path` in config.toml to its full path.";

/**
 * Chooses the Claude CLI for the agent: `[claude] path`, or `claude` on PATH.
 *
 * @param configured `[claude] path`; empty means "find it".
 * @param pathEnv PATH value to search (the login-shell PATH once it is applied).
 * @param home Home directory used to expand `~/` in `configured`.
 * @returns The executable, or an error saying how to fix it.
 */
export function resolveClaudePath(
  configured: string,
  pathEnv: string = process.env.PATH ?? "",
  home: string = homedir(),
): { ok: true; path: string; source: "config" | "path" } | { ok: false; error: string } {
  const check: ToolPathCheck = checkToolPath(configured, "[claude] path", home);
  if (!check.ok) return check;
  if (check.path) return { ok: true, path: check.path, source: "config" };
  const found: string | undefined = findOnPath("claude", pathEnv);
  return found ? { ok: true, path: found, source: "path" } : { ok: false, error: CLAUDE_MISSING_MESSAGE };
}

/** Turn error shown when no Claude CLI can be found. */
export const CLAUDE_MISSING_MESSAGE: string =
  "Claude Code was not found. Install it (`npm install -g @anthropic-ai/claude-code`), run `claude` once to " +
  "sign in, or set `[claude] path` in config.toml to its full path.";
