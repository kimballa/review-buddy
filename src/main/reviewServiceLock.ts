import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { protectDatabaseFiles } from "./statePermissions";

const SQLITE_BUSY = 5;
/** Lets `isServiceRunning` finish its read without making a starting service think it lost the lock. */
const LOCK_WAIT_MS = 250;

/** The process that runs the review service for a database. */
export interface ServiceOwner {
  pid: number;
  /** True for the daemon, false for the app. */
  headless: boolean;
  /** Whether it accepts requests yet. */
  ready: boolean;
}

function lockFileOf(databaseFile: string): string {
  return databaseFile + ".service-lock";
}

function ownerFileOf(databaseFile: string): string {
  return databaseFile + ".service.json";
}

/** A separate database lets SQLite hold an OS lock for this service without locking review state. */
export function lockReviewService(databaseFile: string): DatabaseSync | undefined {
  const lockFile = lockFileOf(databaseFile);
  protectDatabaseFiles(lockFile);
  const lock = new DatabaseSync(lockFile, { timeout: LOCK_WAIT_MS });
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return undefined;
    throw error;
  }
}

/** Whether the app or the daemon is running with this database. The OS drops the lock when it exits. */
export function isServiceRunning(databaseFile: string): boolean {
  const lockFile = lockFileOf(databaseFile);
  if (!existsSync(lockFile)) return false;
  const lock = new DatabaseSync(lockFile, { readOnly: true });
  try {
    lock.prepare("SELECT count(*) FROM sqlite_master").get();
    return false;
  } catch (error) {
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return true;
    throw error;
  } finally {
    lock.close();
  }
}

/** Records this process as the service's owner. Call only while holding the lock. */
export function writeServiceOwner(databaseFile: string, owner: Omit<ServiceOwner, "pid">): void {
  const file = ownerFileOf(databaseFile);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, ...owner }), { mode: 0o600 });
  renameSync(temporary, file);
}

/** Forgets the owner. Call before releasing the lock. */
export function clearServiceOwner(databaseFile: string): void {
  rmSync(ownerFileOf(databaseFile), { force: true });
}

/** The running service's process, or undefined when none runs or it has not recorded itself. */
export function serviceOwner(databaseFile: string): ServiceOwner | undefined {
  // A crash leaves the file behind, and its pid may since belong to another program.
  if (!isServiceRunning(databaseFile)) return undefined;
  try {
    const owner = JSON.parse(readFileSync(ownerFileOf(databaseFile), "utf8")) as ServiceOwner;
    return Number.isSafeInteger(owner.pid) && owner.pid > 0 ? owner : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Asks the running service to quit and waits until it has.
 *
 * @param databaseFile ReviewBuddy state database.
 * @param timeoutMs Longest wait.
 * @returns False when nothing was running.
 * @throws Error when the service cannot be found or does not quit in time.
 */
export async function stopRunningService(databaseFile: string, timeoutMs: number = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let signaled: number | undefined;
  for (let first = true; isServiceRunning(databaseFile); first = false) {
    // Read again each time: a service that is just starting records itself a moment after locking.
    const pid = serviceOwner(databaseFile)?.pid;
    if (pid !== undefined && pid !== signaled) {
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      signaled = pid;
    }
    if (Date.now() >= deadline)
      throw new Error(
        signaled === undefined
          ? "ReviewBuddy is running, but its process could not be found. Quit the app yourself."
          : `ReviewBuddy (process ${signaled}) did not stop in time.`,
      );
    await delay(first ? 50 : 100);
  }
  return signaled !== undefined;
}
