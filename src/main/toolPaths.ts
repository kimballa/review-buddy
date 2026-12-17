// Validates the optional `[tools]` binary paths (gh, codex) from the config file.

import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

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
 * Checks a `[tools]` path from the config file.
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
  const problem: string = `[tools] ${key} = "${value}" in config.toml`;
  if (!isAbsolute(path)) return { ok: false, error: `${problem} must be an absolute path.` };
  try {
    if (!statSync(path).isFile()) return { ok: false, error: `${problem} is not a file.` };
    accessSync(path, constants.X_OK);
  } catch {
    return { ok: false, error: `${problem} is not an executable file.` };
  }
  return { ok: true, path };
}
