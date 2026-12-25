// Elects the one process that runs the review service for a database: the app or the daemon.
//
// The winner keeps an exclusive lock on `<database>.service-lock` and writes its process id into the
// same file. The OS drops the lock however the process ends, so the id counts only while it is held.

import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { protectDatabaseFiles } from "./statePermissions";

const SQLITE_BUSY = 5;
/** Lets `isServiceRunning` finish its read without making a starting service think it lost the lock. */
const LOCK_WAIT_MS = 250;

// SQLite's locks keep other processes from querying the file, but not from reading its header, where
// these two fields belong to the application (https://sqlite.org/fileformat.html#the_database_header).
const USER_VERSION_OFFSET = 60; // Process id.
const APPLICATION_ID_OFFSET = 68; // Flags below.
const HEADER_BYTES = 100;
const HEADLESS = 1;
const READY = 2;

/** The process that runs the review service for a database. */
export interface ServiceOwner {
  pid: number;
  /** True for the daemon, false for the app. */
  headless: boolean;
  /** Whether it accepts requests yet. */
  ready: boolean;
}

/** Held by the process that runs the review service. */
export interface ServiceLock {
  /** Tells other processes that this one now accepts requests. */
  setReady: () => void;
  close: () => void;
}

/** Locks this process holds. */
const held = new Map<string, { db: DatabaseSync; owner: ServiceOwner }>();

function lockFileOf(databaseFile: string): string {
  return databaseFile + ".service-lock";
}

/**
 * Makes this process the one that runs the review service.
 *
 * A separate database lets SQLite hold an OS lock for this service without locking review state.
 *
 * @param databaseFile ReviewBuddy state database.
 * @param headless True for the daemon, false for the app.
 * @returns The lock, or undefined when a service is already running.
 */
export function lockReviewService(databaseFile: string, headless: boolean = false): ServiceLock | undefined {
  const lockFile = lockFileOf(databaseFile);
  if (held.has(lockFile)) return undefined;
  protectDatabaseFiles(lockFile);
  const db = new DatabaseSync(lockFile, { timeout: LOCK_WAIT_MS });
  const owner: ServiceOwner = { pid: process.pid, headless, ready: false };
  const flags = (): number => (owner.headless ? HEADLESS : 0) | (owner.ready ? READY : 0);
  try {
    // Exclusive locking mode keeps the lock after the commit that saves the process id.
    db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE;
      PRAGMA user_version=${owner.pid}; PRAGMA application_id=${flags()}; COMMIT`);
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return undefined;
    throw error;
  }
  held.set(lockFile, { db, owner });
  const close = (): void => {
    if (!held.delete(lockFile)) return;
    process.off("exit", close);
    try {
      db.exec("PRAGMA user_version=0");
    } finally {
      db.close();
    }
  };
  // Also keeps the handle reachable: garbage collecting it would release the lock.
  process.on("exit", close);
  return {
    setReady: () => {
      owner.ready = true;
      db.exec(`PRAGMA application_id=${flags()}`);
    },
    close,
  };
}

/** Whether the app or the daemon is running with this database. */
export function isServiceRunning(databaseFile: string): boolean {
  const lockFile = lockFileOf(databaseFile);
  if (held.has(lockFile)) return true;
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

/** The running service's process, or undefined when none runs or it has not recorded itself. */
export function serviceOwner(databaseFile: string): ServiceOwner | undefined {
  const lockFile = lockFileOf(databaseFile);
  // Opening and closing the file here would drop a lock this process holds.
  const own = held.get(lockFile);
  if (own) return { ...own.owner };
  if (!isServiceRunning(databaseFile)) return undefined;
  const header = readFileSync(lockFile);
  if (header.length < HEADER_BYTES) return undefined;
  const pid = header.readUInt32BE(USER_VERSION_OFFSET);
  const flags = header.readUInt32BE(APPLICATION_ID_OFFSET);
  return pid ? { pid, headless: !!(flags & HEADLESS), ready: !!(flags & READY) } : undefined;
}

/**
 * Waits for a service that is starting to accept requests.
 *
 * @param databaseFile ReviewBuddy state database.
 * @param timeoutMs Longest wait.
 * @returns False when none runs, or it is not ready in time.
 */
export async function serviceReady(databaseFile: string, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    const owner = serviceOwner(databaseFile);
    if (owner?.ready) return true;
    const waited = Date.now() - start;
    // A version that does not record itself never will.
    if (!isServiceRunning(databaseFile) || waited >= timeoutMs || (!owner && waited >= 1000)) return false;
    await delay(50);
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
  let previous: number | undefined;
  let signaled: number | undefined;
  while (isServiceRunning(databaseFile)) {
    const pid = serviceOwner(databaseFile)?.pid;
    // Seen twice, since a new owner briefly holds the lock before it replaces a crashed one's id.
    if (pid !== undefined && pid === previous && pid !== signaled) {
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      signaled = pid;
    }
    previous = pid;
    if (Date.now() >= deadline)
      throw new Error(
        signaled === undefined
          ? "ReviewBuddy is running, but its process could not be found. Quit the app yourself."
          : `ReviewBuddy (process ${signaled}) did not stop in time.`,
      );
    await delay(100);
  }
  return signaled !== undefined;
}
