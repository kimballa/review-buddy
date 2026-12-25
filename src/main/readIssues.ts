import type { DatabaseSync } from "node:sqlite";
import type { Issue, IssueResponse } from "../shared/types";

const ISSUE_COLUMNS = `issues.id, source, body, status, resolution, file, line, end_line AS endLine,
  priority, code, location_head_sha AS locationHeadSha`;

/** An issue together with the pull request it was filed on. */
export interface TrackedIssue extends Issue {
  /** PR key, `owner/repo#123`. */
  pr: string;
  prTitle: string;
  prUrl: string;
}

/** Leaves out the columns that are NULL, as optional properties. */
function withoutNulls<T>(row: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as T;
}

export function readIssues(db: DatabaseSync, key: string): Issue[] {
  return db
    .prepare(
      `SELECT ${ISSUE_COLUMNS}
       FROM issues WHERE pr_id = (SELECT id FROM prs WHERE key = ?) ORDER BY id`,
    )
    .all(key)
    .map((row) => withoutNulls<Issue>(row));
}

/**
 * Reads the issues of tracked pull requests, ordered by repository, PR number, and issue id.
 *
 * @param db Open state database.
 * @param key Limits the result to one PR key, whichever section it is in.
 * @param includeDone Without `key`, whether to read the PRs in Done too.
 * @returns Open and resolved issues.
 */
export function readTrackedIssues(db: DatabaseSync, key?: string, includeDone = false): TrackedIssue[] {
  return db
    .prepare(
      `SELECT prs.key AS pr, prs.title AS prTitle, prs.url AS prUrl, ${ISSUE_COLUMNS}
       FROM issues JOIN prs ON prs.id = issues.pr_id
       WHERE prs.tracked = 1 AND ${key === undefined ? "(? OR prs.section <> 'done')" : "prs.key = ? COLLATE NOCASE"}
       ORDER BY prs.repo, prs.number, issues.id`,
    )
    .all(key ?? Number(includeDone))
    .map((row) => withoutNulls<TrackedIssue>(row));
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
