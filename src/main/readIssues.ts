import type { DatabaseSync } from "node:sqlite";
import type { Issue, IssueResponse } from "../shared/types";

export function readIssues(db: DatabaseSync, key: string): Issue[] {
  return db
    .prepare("SELECT id,source,data FROM issues WHERE pr_id=(SELECT id FROM prs WHERE key=?) ORDER BY id")
    .all(key)
    .map((row) => ({ ...JSON.parse(String(row.data)), id: Number(row.id), source: String(row.source) }));
}

export function readIssueResponses(db: DatabaseSync, key: string): IssueResponse[] {
  return db
    .prepare(
      `SELECT id,issue_id,message,head_sha,status,reply FROM issue_responses
       WHERE pr_id=(SELECT id FROM prs WHERE key=?) ORDER BY id`,
    )
    .all(key)
    .map((row) => ({
      id: Number(row.id),
      issueId: Number(row.issue_id),
      message: String(row.message),
      headSha: String(row.head_sha),
      status: String(row.status) as IssueResponse["status"],
      reply: String(row.reply),
    }));
}
