// `review-buddy start`, `stop` and `status`: the service that polls GitHub and runs reviews.

import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AppPaths } from "../paths";
import { isServiceRunning, serviceOwner, serviceReady } from "../reviewServiceLock";
import { protectPrivateDirectory } from "../statePermissions";

/** Covers a slow login shell and database migrations. */
const START_TIMEOUT_MS = 60_000;
/** Size at which the next start sets the log aside, keeping one old file. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Where the daemon writes what the app prints to its terminal. */
export function daemonLogFile(paths: AppPaths): string {
  return join(paths.dataDir, "daemon.log");
}

function openLog(file: string): number {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  protectPrivateDirectory(dirname(file));
  if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG_BYTES) renameSync(file, file + ".old");
  return openSync(file, "a", 0o600);
}

/**
 * Starts the daemon and waits until it accepts requests.
 *
 * @param paths Config and data locations.
 * @param command Program and arguments that run the daemon.
 * @returns False when the app or a daemon is already running, in which case nothing was started.
 * @throws Error when the daemon exits or does not become ready.
 */
export async function startDaemon(paths: AppPaths, [program, ...args]: string[]): Promise<boolean> {
  // One that is still starting may yet fail, in which case this starts another.
  await serviceReady(paths.databaseFile, START_TIMEOUT_MS);
  if (isServiceRunning(paths.databaseFile)) return false;
  const logFile = daemonLogFile(paths);
  const output = openLog(logFile);
  let failure: Error | undefined;
  let exited = false;
  // Detached, so it outlives this command and its terminal.
  const child = spawn(program, args, {
    detached: true,
    stdio: ["ignore", output, output],
    windowsHide: true,
  });
  closeSync(output);
  child.once("error", (error) => (failure = error));
  child.once("exit", () => (exited = true));
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await delay(100);
    const owner = serviceOwner(paths.databaseFile);
    if (owner?.ready) {
      child.unref();
      return owner.pid === child.pid;
    }
    if (failure) break;
    if (exited) {
      // Another start won the lock, so ours had nothing to do. Wait for that one instead.
      await serviceReady(paths.databaseFile, deadline - Date.now());
      if (isServiceRunning(paths.databaseFile)) return false;
      break;
    }
  }
  child.unref();
  throw new Error(
    `The daemon ${failure ? `could not run (${failure.message})` : exited ? "stopped while starting" : "is taking too long to start"}. See ${logFile}.`,
  );
}
