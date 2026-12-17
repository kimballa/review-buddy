// Loads the user's login-shell PATH so tools such as gh and codex resolve when the app is launched
// from Finder or the Dock, which start apps with launchd's minimal PATH.

import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { elapsed, log } from "./log";

/** Runs a program with arguments and resolves with stdout; rejects on failure or timeout. */
export type ShellRunner = (file: string, args: string[], timeoutMs: number) => Promise<string>;

/** Brackets the PATH in the shell's output, so text printed by rc files is ignored. */
const MARKER: string = "__REVIEWBUDDY_PATH__";

/** Longest wait for the login shell; slow rc files must not hold up startup indefinitely. */
const SHELL_TIMEOUT_MS: number = 5_000;

/**
 * Extracts the PATH from login-shell output.
 *
 * @param stdout Output of the shell command, possibly with rc-file noise around the markers.
 * @returns The PATH between the markers, or undefined when absent or empty.
 */
export function parseShellPath(stdout: string): string | undefined {
  const start: number = stdout.indexOf(MARKER);
  const end: number = stdout.indexOf(MARKER, start + MARKER.length);
  if (start < 0 || end < 0) return undefined;
  const path: string = stdout.slice(start + MARKER.length, end).trim();
  return path === "" ? undefined : path;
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
 * Reads PATH from an interactive login shell.
 *
 * @param shell Shell executable, e.g. `/bin/zsh`.
 * @param run Command runner; tests inject a stub.
 * @returns The shell's PATH, or undefined when the shell fails, times out, or prints no PATH.
 */
export async function loginShellPath(
  shell: string,
  run: ShellRunner = execRunner,
): Promise<string | undefined> {
  try {
    const stdout: string = await run(
      shell,
      ["-ilc", `printf '%s%s%s' '${MARKER}' "$PATH" '${MARKER}'`],
      SHELL_TIMEOUT_MS,
    );
    return parseShellPath(stdout);
  } catch {
    return undefined;
  }
}

/**
 * Prepends the login shell's PATH to `process.env.PATH`; does nothing on Windows or on failure.
 *
 * @returns Promise resolved once PATH has been updated (or left alone).
 */
export async function applyLoginShellPath(): Promise<void> {
  if (process.platform === "win32") return;
  const shell: string = process.env.SHELL || userInfo().shell || "/bin/sh";
  const started: number = Date.now();
  const path: string | undefined = await loginShellPath(shell);
  if (!path) {
    log.warn("app", `could not read PATH from login shell ${shell}; keeping the launch PATH`);
    return;
  }
  process.env.PATH = mergePaths(path, process.env.PATH ?? "");
  const count: number = process.env.PATH.split(":").length;
  log.info("app", `loaded PATH from login shell ${shell} in ${elapsed(started)} (${count} directories)`);
}
