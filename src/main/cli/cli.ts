// Entry point of the `review-buddy` CLI, run under Node (or the app's Electron as Node).

import { homedir } from "node:os";
import { resolveAppPaths } from "../paths";
import { runCli } from "./run";

// A reader that stops early, as in `review-buddy issue list | head`, is not an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

void runCli(process.argv.slice(2), {
  paths: resolveAppPaths(process.env, homedir()),
  columns: process.stdout.columns,
}).then(({ code, stdout, stderr }) => {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  // Not process.exit, which can cut off output still being written to a pipe.
  process.exitCode = code;
});
