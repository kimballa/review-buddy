// Entry point of the `review-buddy` CLI, run under Node (or the app's Electron as Node).

import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveAppPaths } from "../paths";
import { runCli } from "./run";

/** Runs the daemon the way this CLI is run: from its sources, or built. */
function daemonCommand(entry: string): string[] {
  const directory = dirname(entry);
  const node = [process.execPath, ...process.execArgv];
  if (!entry.endsWith(".ts")) return [...node, join(directory, "..", "daemon", "daemon.js")];
  const runner = resolve(directory, "..", "..", "..", "scripts", "runSource.mjs");
  return [...node, runner, join(directory, "..", "daemon", "daemon.ts")];
}

// A reader that stops early, as in `review-buddy issue list | head`, is not an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

void runCli(process.argv.slice(2), {
  paths: resolveAppPaths(process.env, homedir()),
  daemonCommand: daemonCommand(process.argv[1]),
  columns: process.stdout.columns,
}).then(({ code, stdout, stderr }) => {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  // Not process.exit, which can cut off output still being written to a pipe.
  process.exitCode = code;
});
