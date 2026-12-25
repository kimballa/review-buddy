import type { DatabaseSync } from "node:sqlite";
import type { Issue, IssueResponse } from "../shared/types";

export function readIssues(db: DatabaseSync, key: string): Issue[] {
  return db
    .prepare(
      `SELECT id, source, body, status, resolution, file, line, end_line AS endLine, priority, code,
         location_head_sha AS locationHeadSha
       FROM issues WHERE pr_id = (SELECT id FROM prs WHERE key = ?) ORDER BY id`,
    )
    .all(key)
    .map(
      (row) =>
        Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as unknown as Issue,
    );
}

export function readIssueResponses(db: DatabaseSync, key: string): IssueResponse[] {
  return db
    .prepare(
      `SELECT id,issue_id,message,head_sha,status,reply FROM issue_responses
       WHERE issue_id IN (SELECT id FROM issues WHERE pr_id=(SELECT id FROM prs WHERE key=?)) ORDER BY id`,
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
