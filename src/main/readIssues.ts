import type { DatabaseSync } from "node:sqlite";
import type { Issue } from "../shared/types";

export function readIssues(db: DatabaseSync, key: string): Issue[] {
  return db
    .prepare("SELECT id,source,data FROM issues WHERE pr_key=? ORDER BY id")
    .all(key)
    .map((row) => ({ ...JSON.parse(String(row.data)), id: Number(row.id), source: String(row.source) }));
}
