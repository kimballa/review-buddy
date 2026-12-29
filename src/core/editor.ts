// Opens files in the user's editor. PR files are untrusted, so they never go to the OS's default app
// for their type, which runs some of them (macOS runs a `.command` file in Terminal).

import { spawn } from "node:child_process";
import { basename, join } from "node:path";

/** Editors that need a terminal, which the app cannot give them. */
const TERMINAL_EDITORS = new Set(["vi", "vim", "nvim", "nano", "pico", "micro", "hx", "helix", "ed"]);

/** Editors that take `-g file:line`, and those that take `file:line`. */
const GOTO_EDITORS = new Set(["code", "code-insiders", "codium", "cursor", "windsurf"]);
const SUFFIX_EDITORS = new Set(["subl", "zed"]);

/**
 * Chooses the command that opens a file: `$VISUAL`, `$EDITOR`, VS Code, then the default text editor.
 *
 * @param vscode Path of the VS Code app, or empty when it is not installed.
 * @param line Line to show, in editors known to support it.
 * @returns The program and its arguments, or undefined when there is no editor.
 */
export function editorCommand(
  env: NodeJS.ProcessEnv,
  vscode: string,
  platform: NodeJS.Platform,
  file: string,
  line?: number,
): string[] | undefined {
  for (const value of [env.VISUAL, env.EDITOR]) {
    const command = value?.trim().split(/\s+/) ?? [];
    const name = basename(command[0] ?? "");
    if (!name || TERMINAL_EDITORS.has(name)) continue;
    if (line && GOTO_EDITORS.has(name)) return [...command, "-g", `${file}:${line}`];
    return [...command, line && SUFFIX_EDITORS.has(name) ? `${file}:${line}` : file];
  }
  if (!vscode) return platform === "darwin" ? ["open", "-t", file] : undefined;
  const program = platform === "darwin" ? join(vscode, "Contents/Resources/app/bin/code") : vscode;
  return line ? [program, "-g", `${file}:${line}`] : [program, file];
}

/** Starts an editor command. Rejects when the program cannot start. */
export function startEditor([program, ...args]: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
