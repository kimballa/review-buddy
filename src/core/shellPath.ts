// Loads the user's login-shell PATH so tools such as gh and codex resolve when the app is launched
// from Finder or the Dock, which start apps with launchd's minimal PATH. Loads their editor as well.

import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { elapsed, log } from "./log";

/** Runs a program with arguments and resolves with stdout; rejects on failure or timeout. */
export type ShellRunner = (file: string, args: string[], timeoutMs: number) => Promise<string>;

/** Brackets each value in the shell's output, so text printed by rc files is ignored. */
const MARKER: string = "__REVIEWBUDDY_PATH__";

/** Longest wait for the login shell; slow rc files must not hold up startup indefinitely. */
const SHELL_TIMEOUT_MS: number = 5_000;

export interface ShellEnv {
  path: string;
  /** `$VISUAL` and `$EDITOR`; empty when unset. */
  visual: string;
  editor: string;
}

/**
 * Extracts the environment from login-shell output.
 *
 * @param stdout Output of the shell command, possibly with rc-file noise around the markers.
 * @returns The values between the markers, or undefined when a marker is missing or the PATH is empty.
 */
export function parseShellEnv(stdout: string): ShellEnv | undefined {
  const parts: string[] = stdout.split(MARKER).map((value: string) => value.trim());
  if (parts.length !== 5 || parts[1] === "") return undefined;
  return { path: parts[1], visual: parts[2], editor: parts[3] };
}

/**
 * Merges two PATH values, keeping the first occurrence of each directory.
 *
 * @param preferred Directories searched first (the login shell's PATH).
 * @param current Directories from the current environment, appended when not already present.
 * @returns The merged PATH.
 */
export function mergePaths(preferred: string, current: string): string {
  const dirs: string[] = [...preferred.split(":"), ...current.split(":")].filter((dir: string) => dir !== "");
  return [...new Set(dirs)].join(":");
}

const execRunner: ShellRunner = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      // Keep oh-my-zsh and similar from prompting or updating in the non-tty shell.
      { timeout: timeoutMs, env: { ...process.env, DISABLE_AUTO_UPDATE: "true" } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/**
 * Reads PATH and the editor from an interactive login shell.
 *
 * @param shell Shell executable, e.g. `/bin/zsh`.
 * @param run Command runner; tests inject a stub.
 * @returns The shell's values, or undefined when the shell fails, times out, or prints no PATH.
 */
export async function loginShellEnv(
  shell: string,
  run: ShellRunner = execRunner,
): Promise<ShellEnv | undefined> {
  try {
    const stdout: string = await run(
      shell,
      ["-ilc", `printf '%s' '${MARKER}' "$PATH" '${MARKER}' "$VISUAL" '${MARKER}' "$EDITOR" '${MARKER}'`],
      SHELL_TIMEOUT_MS,
    );
    return parseShellEnv(stdout);
  } catch {
    return undefined;
  }
}

/**
 * Prepends the login shell's PATH to `process.env.PATH` and fills in an unset `VISUAL` or `EDITOR`; does
 * nothing on Windows or on failure.
 *
 * @returns Promise resolved once PATH has been updated (or left alone).
 */
export async function applyLoginShellPath(): Promise<void> {
  if (process.platform === "win32") return;
  const shell: string = process.env.SHELL || userInfo().shell || "/bin/sh";
  const started: number = Date.now();
  const env: ShellEnv | undefined = await loginShellEnv(shell);
  if (!env) {
    log.warn("app", `could not read PATH from login shell ${shell}; keeping the launch PATH`);
    return;
  }
  process.env.PATH = mergePaths(env.path, process.env.PATH ?? "");
  if (env.visual) process.env.VISUAL ||= env.visual;
  if (env.editor) process.env.EDITOR ||= env.editor;
  const count: number = process.env.PATH.split(":").length;
  log.info("app", `loaded PATH from login shell ${shell} in ${elapsed(started)} (${count} directories)`);
}
