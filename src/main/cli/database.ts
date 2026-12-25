// Read-only access to the state database, which works whether or not ReviewBuddy is running.

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { TrackedPr } from "../../shared/types";
import { readTrackedPrs } from "../readPrs";

/**
 * Runs queries against one consistent view of the database.
 *
 * @param databaseFile ReviewBuddy state database.
 * @param query Reads what the command needs.
 * @throws Error when there is no database or it cannot be read.
 */
export function readDatabase<T>(databaseFile: string, query: (db: DatabaseSync) => T): T {
  if (!existsSync(databaseFile))
    throw new Error(
      `No ReviewBuddy data at ${databaseFile}. Open ReviewBuddy, or run \`review-buddy start\`, first.`,
    );
  const db = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=3000; BEGIN");
    return query(db);
  } finally {
    db.close();
  }
}

/** Finds a tracked PR by key, ignoring case; throws when it is not tracked. */
export function trackedPr(db: DatabaseSync, key: string): TrackedPr {
  const pr = readTrackedPrs(db).find((candidate) => candidate.key.toLowerCase() === key.toLowerCase());
  if (!pr) throw new Error(`${key} is not tracked in ReviewBuddy.`);
  return pr;
}
