import { DatabaseSync } from "node:sqlite";
import { protectDatabaseFiles } from "./statePermissions";

/** A separate database lets SQLite hold an OS lock for this service without locking review state. */
export function lockReviewService(databaseFile: string): DatabaseSync | undefined {
  const lockFile = databaseFile + ".service-lock";
  protectDatabaseFiles(lockFile);
  const lock = new DatabaseSync(lockFile);
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === 5) return undefined; // SQLITE_BUSY
    throw error;
  }
}
