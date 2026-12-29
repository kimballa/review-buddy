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
    baseSha: String(row.base_sha),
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
 * @param after Skip messages up to this id.
 */
export function readAgentReplies(
  db: DatabaseSync,
  key: string,
  limit: number = -1,
  after: number = 0,
): AgentReplyRow[] {
  return db
    .prepare(
      `SELECT body,created_at FROM message_entries
       WHERE conversation_id=(SELECT conversation_id FROM conversation_keys WHERE key=?)
         AND role='agent' AND reviewer_id IS NULL AND reviewer_request IS NULL AND id>?
       ORDER BY id DESC LIMIT ?`,
    )
    .all(key, after, limit) as unknown as AgentReplyRow[];
}

/** Joins the agent's name to its error in the message saved when a turn fails. */
export const COULD_NOT_RUN = " could not run: ";
/** Starts the message saved when a turn fails while recovering an earlier review. */
export const RECOVERY_FAILED = "Specialist triage recovery failed.";
/** In the message saved when chat is refused before a turn starts. */
export const NOT_SENT = " This batch was not sent.";

/** The main conversation's latest turn. Replies are rows as stored. */
export type LatestTurn =
  | { status: "in progress"; previous?: AgentReplyRow }
  | { status: "finished"; result: AgentReplyRow }
  | { status: "error"; error?: string };

/**
 * Reads how the latest turn on a PR went.
 *
 * @param db Open state database.
 * @param key Stored PR key.
 * @param working Whether a turn is running or queued, which only the running service knows; undefined
 *   when none runs.
 */
export function readLatestTurn(db: DatabaseSync, key: string, working: boolean | undefined): LatestTurn {
  // A reply from before a reset no longer describes the PR.
  const start = Number(
    db
      .prepare(
        `SELECT history_after_message_id AS id FROM conversations
         WHERE id=(SELECT conversation_id FROM conversation_keys WHERE key=?)`,
      )
      .get(key)?.id ?? 0,
  );
  const [reply] = readAgentReplies(db, key, 1, start);
  if (working) return { status: "in progress", ...(reply && { previous: reply }) };
  // A failure counts until a later turn replies.
  const failure = db
    .prepare(
      `SELECT body FROM message_entries
       WHERE conversation_id=(SELECT conversation_id FROM conversation_keys WHERE key=?1)
         AND role='system' AND reviewer_id IS NULL
         AND (instr(body, ?2) > 0 OR instr(body, ?3) = 1 OR instr(body, ?4) > 0)
         AND id > COALESCE((SELECT MAX(id) FROM message_entries
           WHERE conversation_id=(SELECT conversation_id FROM conversation_keys WHERE key=?1)
             AND role='agent' AND reviewer_id IS NULL AND reviewer_request IS NULL), 0)
         AND id > ?5
       ORDER BY id DESC LIMIT 1`,
    )
    .get(key, COULD_NOT_RUN, RECOVERY_FAILED, NOT_SENT, start);
  if (failure) return { status: "error", error: String(failure.body) };
  if (reply) return { status: "finished", result: reply };
  const pr = db.prepare("SELECT first_look_pending,turns_paused FROM prs WHERE key=?").get(key);
  if (pr?.turns_paused) return { status: "error", error: "Stopped by you." };
  // Without a service, an unfinished first look waits for the next start, which resumes it.
  return { status: working === undefined && pr?.first_look_pending ? "in progress" : "error" };
}
