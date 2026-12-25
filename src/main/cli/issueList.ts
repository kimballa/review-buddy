// `review-buddy issue list`: prints the saved issues of tracked pull requests.

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { comparePriority } from "../../shared/priority";
import { ISSUE_RESOLUTION_TITLES } from "../../shared/types";
import { readTrackedIssues } from "../readIssues";
import type { TrackedIssue } from "../readIssues";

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
  if (!existsSync(databaseFile))
    throw new Error(`No ReviewBuddy data at ${databaseFile}. Open ReviewBuddy once first.`);
  const db = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=3000; BEGIN");
    if (
      pr !== undefined &&
      !db.prepare("SELECT 1 FROM prs WHERE key = ? COLLATE NOCASE AND tracked = 1").get(pr)
    )
      throw new Error(`${pr} is not tracked in ReviewBuddy.`);
    // The query is ordered by PR, and the sort is stable, so ids break priority ties.
    return readTrackedIssues(db, pr, all)
      .filter((issue) => all || issue.status === "open")
      .sort((a, b) => (a.pr === b.pr ? comparePriority(a.priority, b.priority) : 0));
  } finally {
    db.close();
  }
}

/** Issue and PR text comes from other people and agents; keep it from driving the terminal. */
function printable(text: string): string {
  const plain = text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
  // Every control character but the newline.
  // eslint-disable-next-line no-control-regex
  return plain.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

/** Wraps one line at spaces, indenting continuations like the line itself (or its list marker). */
function wrap(line: string, width: number): string[] {
  const hang = " ".repeat(line.match(/^\s*(?:[-*+] |\d+[.)] )?/)![0].length);
  const lines: string[] = [];
  let rest = line;
  while (rest.length > width) {
    const space = rest.lastIndexOf(" ", width);
    // A word longer than the line, such as a URL, stays whole.
    const end = space > hang.length ? space : rest.indexOf(" ", width);
    if (end < 0) break;
    lines.push(rest.slice(0, end).trimEnd());
    rest = hang + rest.slice(end).trimStart();
  }
  lines.push(rest);
  return lines;
}

/** Wraps Markdown for reading, leaving fenced code as written. */
function wrapBody(body: string, width: number): string[] {
  let fenced = false;
  return printable(body)
    .trim()
    .split("\n")
    .flatMap((line) => {
      const fence = /^\s*(```|~~~)/.test(line);
      if (fence) fenced = !fenced;
      return fence || fenced ? [line] : wrap(line, width);
    });
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function issueHeading(issue: TrackedIssue, all: boolean): string {
  const location = issue.file
    ? issue.file +
      (issue.line ? `:${issue.line}` : "") +
      (issue.line && issue.endLine && issue.endLine !== issue.line ? `-${issue.endLine}` : "")
    : "";
  const resolution = issue.resolution ? ` (${ISSUE_RESOLUTION_TITLES[issue.resolution]})` : "";
  return printable(
    [
      issue.code || `#${issue.id}`,
      issue.priority,
      // Every issue is open unless resolved ones were asked for.
      all ? issue.status + resolution : "",
      location,
    ]
      .filter(Boolean)
      .join("  "),
  ).replace(/\n/g, " ");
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
      lines.push(`${issue.pr}  ${printable(issue.prTitle).replace(/\n/g, " ")}`.trimEnd());
      if (issue.prUrl) lines.push(printable(issue.prUrl));
      lines.push("");
    }
    const indent = "      ";
    lines.push(`  ${issueHeading(issue, all)}`);
    lines.push(...wrapBody(issue.body, width - indent.length).map((line) => (indent + line).trimEnd()));
    lines.push(`${indent}— ${printable(issue.source).replace(/\n/g, " ")}`, "");
  }
  const open = issues.filter((issue) => issue.status === "open").length;
  const total = all ? `${count(issues.length, "issue")} (${open} open)` : count(open, "open issue");
  lines.push(`${total} on ${count(new Set(issues.map((issue) => issue.pr)).size, "pull request")}.`);
  return lines.join("\n");
}
