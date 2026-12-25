// `review-buddy issue list`: prints the saved issues of tracked pull requests.

import { comparePriority } from "../../shared/priority";
import { ISSUE_RESOLUTION_TITLES } from "../../shared/types";
import { readTrackedIssues } from "../readIssues";
import type { TrackedIssue } from "../readIssues";
import { readDatabase, trackedPr } from "./database";
import { count, oneLine, wrapBody } from "./text";

export interface IssueListOptions {
  /** PR key to limit the list to. */
  pr?: string;
  /** Include resolved issues and, without `pr`, the PRs in Done. */
  all: boolean;
}

/**
 * Reads the issues to list, without writing to the database. The app does not need to be running.
 *
 * @param databaseFile ReviewBuddy state database.
 * @param options Which issues to return.
 * @returns Issues ordered by PR, then priority (P0 first, none last), then id.
 * @throws Error when there is no database, it cannot be read, or the requested PR is not tracked.
 */
export function listIssues(databaseFile: string, { pr, all }: IssueListOptions): TrackedIssue[] {
  return readDatabase(databaseFile, (db) => {
    if (pr !== undefined) trackedPr(db, pr);
    // The query is ordered by PR, and the sort is stable, so ids break priority ties.
    return readTrackedIssues(db, pr, all)
      .filter((issue) => all || issue.status === "open")
      .sort((a, b) => (a.pr === b.pr ? comparePriority(a.priority, b.priority) : 0));
  });
}

function issueHeading(issue: TrackedIssue, all: boolean): string {
  const location = issue.file
    ? issue.file +
      (issue.line ? `:${issue.line}` : "") +
      (issue.line && issue.endLine && issue.endLine !== issue.line ? `-${issue.endLine}` : "")
    : "";
  const resolution = issue.resolution ? ` (${ISSUE_RESOLUTION_TITLES[issue.resolution]})` : "";
  return oneLine(
    [
      `#${issue.id}`, // What `issue close` takes.
      issue.code,
      issue.priority,
      // Every issue is open unless resolved ones were asked for.
      all ? issue.status + resolution : "",
      location,
    ]
      .filter(Boolean)
      .join("  "),
  );
}

/**
 * Formats issues for reading in a terminal, grouped by pull request.
 *
 * @param issues Issues ordered by PR.
 * @param options The options they were listed with.
 * @param width Column to wrap issue text at.
 * @returns The text, without a trailing newline.
 */
export function formatIssues(issues: TrackedIssue[], { pr, all }: IssueListOptions, width: number): string {
  if (!issues.length) return `No ${all ? "" : "open "}issues${pr ? ` on ${pr}` : ""}.`;
  const lines: string[] = [];
  let current = "";
  for (const issue of issues) {
    if (issue.pr !== current) {
      current = issue.pr;
      lines.push(`${issue.pr}  ${oneLine(issue.prTitle)}`.trimEnd());
      if (issue.prUrl) lines.push(oneLine(issue.prUrl));
      lines.push("");
    }
    const indent = "      ";
    lines.push(`  ${issueHeading(issue, all)}`);
    lines.push(...wrapBody(issue.body, width - indent.length).map((line) => (indent + line).trimEnd()));
    lines.push(`${indent}— ${oneLine(issue.source)}`, "");
  }
  const open = issues.filter((issue) => issue.status === "open").length;
  const total = all ? `${count(issues.length, "issue")} (${open} open)` : count(open, "open issue");
  lines.push(`${total} on ${count(new Set(issues.map((issue) => issue.pr)).size, "pull request")}.`);
  return lines.join("\n");
}
