// `review-buddy pr list`, `pr status` and `pr latest`: what ReviewBuddy knows about pull requests.

import type { DatabaseSync } from "node:sqlite";
import { classificationReason, parseDirectives, withoutDirectives } from "../../shared/directives";
import { RECOMMENDATION_TITLES, SECTION_TITLES } from "../../shared/types";
import type { Recommendation, TrackedPr } from "../../shared/types";
import { readIssues } from "../readIssues";
import { readAgentReplies, readLatestTurn, readTrackedPrs } from "../readPrs";
import type { LatestTurn } from "../readPrs";
import { readDatabase, trackedPr } from "./database";
import { count, oneLine, wrapBody } from "./text";

/** A PR with ReviewBuddy's verdict and issue counts; also the shape of `--json` output. */
export interface PrOverview {
  pr: string;
  title: string;
  url: string;
  author: string;
  state: TrackedPr["state"];
  section: TrackedPr["section"];
  /** The agent's latest recommendation; null until it makes one. */
  recommendation: Recommendation | null;
  /** Why it chose the recommendation. */
  reason: string;
  tags: string[];
  ci: { status: TrackedPr["ciStatus"]; detail: string };
  issues: { open: number; closed: number };
  /** Review threads the user started on GitHub. */
  threads: { total: number; unresolved: number };
  headSha: string;
  /** Commit the agent last reviewed; empty before the first look finishes. */
  lastReviewedSha: string;
  summary: string;
}

function overview(db: DatabaseSync, pr: TrackedPr): PrOverview {
  const issues = readIssues(db, pr.key);
  const open = issues.filter(({ status }) => status === "open").length;
  let recommendation: Recommendation | null = null;
  let reason = "";
  for (const { body } of readAgentReplies(db, pr.key)) {
    const classification = parseDirectives(body).classification;
    if (!classification?.recommendation) continue;
    recommendation = classification.recommendation;
    reason = classificationReason(classification.reason).detail.trim();
    break;
  }
  return {
    pr: pr.key,
    title: pr.title,
    url: pr.url,
    author: pr.author,
    state: pr.state,
    section: pr.section,
    recommendation,
    reason,
    tags: [pr.triageTag, ...pr.userTags].filter(Boolean),
    ci: { status: pr.ciStatus, detail: pr.ciDetail },
    issues: { open, closed: issues.length - open },
    threads: { total: pr.threadsTotal, unresolved: pr.threadsUnresolved },
    headSha: pr.headSha,
    lastReviewedSha: pr.lastReviewedSha,
    summary: pr.summary,
  };
}

/**
 * Lists tracked PRs in the order the app shows them.
 *
 * @param databaseFile ReviewBuddy state database.
 * @param all Include the PRs in Done.
 */
export function listPrs(databaseFile: string, all: boolean): PrOverview[] {
  return readDatabase(databaseFile, (db) =>
    readTrackedPrs(db)
      .filter(({ section }) => all || section !== "done")
      .map((pr) => overview(db, pr)),
  );
}

/** Reads one tracked PR; throws when it is not tracked. */
export function prStatus(databaseFile: string, key: string): PrOverview {
  return readDatabase(databaseFile, (db) => overview(db, trackedPr(db, key)));
}

/** Reads how the latest turn on a PR went; throws when the PR is not tracked. */
export function latestTurn(databaseFile: string, key: string, working: boolean | undefined): LatestTurn {
  return readDatabase(databaseFile, (db) => readLatestTurn(db, trackedPr(db, key).key, working));
}

function ciText({ status, detail }: PrOverview["ci"]): string {
  if (status === "none") return "none";
  return detail ? `${status} (${detail})` : status;
}

function heading(pr: PrOverview): string {
  return `${pr.pr}  ${oneLine(pr.title)}`.trimEnd();
}

/** Formats `pr list`, grouped by section. */
export function formatPrList(prs: PrOverview[], all: boolean): string {
  if (!prs.length) return all ? "No tracked pull requests." : "No tracked pull requests outside Done.";
  const lines: string[] = [];
  let section = "";
  for (const pr of prs) {
    if (pr.section !== section) {
      if (section) lines.push("");
      section = pr.section;
      lines.push(SECTION_TITLES[pr.section]);
    }
    const facts = [
      pr.recommendation ? RECOMMENDATION_TITLES[pr.recommendation] : "No recommendation yet",
      count(pr.issues.open, "open issue"),
      pr.ci.status === "none" ? "" : `CI ${pr.ci.status}`,
      pr.state === "open" ? "" : pr.state,
    ];
    lines.push(`  ${heading(pr)}`, `      ${facts.filter(Boolean).join(" · ")}`);
  }
  lines.push("", `${count(prs.length, "pull request")}.`);
  return lines.join("\n");
}

/** Formats `pr status`. */
export function formatPrStatus(pr: PrOverview, width: number): string {
  const reviewed = !pr.lastReviewedSha
    ? "not yet"
    : pr.lastReviewedSha === pr.headSha
      ? `up to date (${pr.headSha.slice(0, 7)})`
      : `${pr.lastReviewedSha.slice(0, 7)}, not yet the latest ${pr.headSha.slice(0, 7)}`;
  const rows: [string, string][] = [
    ["Recommendation", pr.recommendation ? RECOMMENDATION_TITLES[pr.recommendation] : "none yet"],
    ["Section", SECTION_TITLES[pr.section]],
    ["Issues", `${pr.issues.open} open, ${pr.issues.closed} closed`],
    ["Reviewed", reviewed],
    ["State", pr.author ? `${pr.state}, by ${pr.author}` : pr.state],
    ["CI", ciText(pr.ci)],
    ["Your threads", `${pr.threads.unresolved} unresolved of ${pr.threads.total}`],
    ["Tags", pr.tags.join(", ")],
  ];
  const lines = [heading(pr), ...(pr.url ? [oneLine(pr.url)] : []), ""];
  for (const [label, value] of rows) if (value) lines.push(`  ${(label + ":").padEnd(16)}${oneLine(value)}`);
  for (const [label, text] of [
    ["Why", pr.reason],
    ["Summary", pr.summary],
  ])
    if (text)
      lines.push("", `  ${label}:`, ...wrapBody(text, width - 4).map((line) => ("    " + line).trimEnd()));
  return lines.join("\n");
}

/** Formats `pr latest`. */
export function formatLatest(key: string, turn: LatestTurn, width: number): string {
  if (turn.status === "error")
    return [`${key}  Error`, "", ...wrapBody(turn.error || "The latest turn failed.", width)].join("\n");
  const reply = turn.status === "finished" ? turn.result : turn.previous;
  const progress = turn.status === "in progress" ? "In progress" : "";
  if (!reply) return `${key}  ${progress}`;
  const at = new Date(reply.created_at).toLocaleString();
  // A reply may hold nothing but a classification, whose reason then says what the agent found.
  const body = withoutDirectives(reply.body) || parseDirectives(reply.body).classification?.reason;
  return [
    `${key}  ${progress ? `${progress}. Previous reply, ${at}:` : at}`,
    "",
    ...(body ? wrapBody(body, width) : ["(no text)"]),
  ].join("\n");
}
