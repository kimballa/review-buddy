// Reads tracked pull requests and the agent's replies, for the app and for readers outside it.

import type { DatabaseSync } from "node:sqlite";
import { SECTION_IDS } from "../shared/types";
import type { CiStatus, PrState, SectionId, TrackedPr } from "../shared/types";

type Row = Record<string, unknown>;

export function rowToPr(row: Row, userTags: string[]): TrackedPr {
  return {
    key: String(row.key),
    repo: String(row.repo),
    number: Number(row.number),
    title: String(row.title),
    url: String(row.url),
    author: String(row.author),
    state: String(row.state) as PrState,
    section: String(row.section) as SectionId,
    position: Number(row.position),
    headSha: String(row.head_sha),
    lastReviewedSha: String(row.last_reviewed_sha),
    headAuthor: String(row.head_author),
    ciStatus: String(row.ci_status) as CiStatus,
    ciDetail: String(row.ci_detail),
    lastCiResult:
      row.last_ci_result === "passing" || row.last_ci_result === "failing" ? row.last_ci_result : null,
    threadsTotal: Number(row.threads_total),
    threadsUnresolved: Number(row.threads_unresolved),
    summary: String(row.summary),
    triageTag: String(row.triage_tag),
    ...(typeof row.review_update_message_id === "number" && {
      reviewUpdateMessageId: row.review_update_message_id,
    }),
    userTags,
    addedAt: String(row.added_at),
    updatedAt: String(row.updated_at),
  };
}

/** Reads tracked PRs in display order: by section, then position. */
export function readTrackedPrs(db: DatabaseSync): TrackedPr[] {
  const rows: Row[] = db.prepare("SELECT * FROM prs WHERE tracked = 1 ORDER BY position").all() as Row[];
  const tags: Map<string, string[]> = new Map();
  for (const tag of db
    .prepare(
      "SELECT key, tag FROM pr_tags JOIN prs ON prs.id = pr_tags.pr_id ORDER BY created_at, pr_tags.id",
    )
    .all() as Row[]) {
    const key: string = String(tag.key);
    tags.set(key, [...(tags.get(key) ?? []), String(tag.tag)]);
  }
  const prs: TrackedPr[] = rows.map((row: Row) => rowToPr(row, tags.get(String(row.key)) ?? []));
  return prs.sort(
    (a: TrackedPr, b: TrackedPr) =>
      SECTION_IDS.indexOf(a.section) - SECTION_IDS.indexOf(b.section) || a.position - b.position,
  );
}

/** One reply of the main ReviewBuddy conversation. */
export interface AgentReplyRow {
  body: string;
  created_at: string;
}

/**
 * Reads the main agent's replies on a PR, newest first. Specialists' reports are left out.
 *
 * @param db Open state database.
 * @param key Stored PR key.
 * @param limit Most replies to read; -1 reads all.
 */
export function readAgentReplies(db: DatabaseSync, key: string, limit: number = -1): AgentReplyRow[] {
  return db
    .prepare(
      `SELECT body,created_at FROM message_entries
       WHERE conversation_id=(SELECT conversation_id FROM conversation_keys WHERE key=?)
         AND role='agent' AND reviewer_id IS NULL AND reviewer_request IS NULL
       ORDER BY id DESC LIMIT ?`,
    )
    .all(key, limit) as unknown as AgentReplyRow[];
}
