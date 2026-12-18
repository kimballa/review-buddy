// SQLite-backed persistence for tracked PRs, their conversations, and agent config proposals.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import { emptyOrder, moveInOrder } from "../shared/sections";
import type { SectionOrder } from "../shared/sections";
import { SECTION_IDS } from "../shared/types";
import { checkUserTag } from "../shared/userTags";
import type { UserTagCheck } from "../shared/userTags";
import type {
  CiStatus,
  ConfigProposal,
  ConversationMessage,
  MessageRole,
  PrState,
  ProposableConfigKey,
  ProposalStatus,
  SectionId,
  TrackedPr,
} from "../shared/types";

/** PR fields the poller and agent may update; key, repo, number, and ordering are managed separately. */
export type PrUpdate = Partial<
  Omit<
    TrackedPr,
    "key" | "repo" | "number" | "section" | "position" | "mine" | "userTags" | "addedAt" | "updatedAt"
  >
> & {
  /** Total PR conversation comment count, used to detect new comments. */
  commentCount?: number;
};

/** Fields required to start tracking a PR. */
export interface NewPr {
  /** Repository in `owner/name` form. */
  repo: string;
  /** PR number. */
  number: number;
  /** PR title. */
  title: string;
  /** Canonical GitHub URL. */
  url: string;
  /** Author login. */
  author: string;
  /** Lifecycle state. */
  state: PrState;
}

const SCHEMA: string = `
CREATE TABLE IF NOT EXISTS prs (
  key TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  section TEXT NOT NULL,
  position INTEGER NOT NULL,
  head_sha TEXT NOT NULL DEFAULT '',
  last_reviewed_sha TEXT NOT NULL DEFAULT '',
  head_author TEXT NOT NULL DEFAULT '',
  ci_status TEXT NOT NULL DEFAULT 'none',
  ci_detail TEXT NOT NULL DEFAULT '',
  last_ci_result TEXT,
  threads_total INTEGER NOT NULL DEFAULT 0,
  threads_unresolved INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  triage_tag TEXT NOT NULL DEFAULT '',
  agent_thread_id TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_key TEXT NOT NULL,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_pr_key ON messages (pr_key, id);
CREATE TABLE IF NOT EXISTS message_context (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  reviewer TEXT NOT NULL,
  launch TEXT NOT NULL,
  template TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pr_tags (
  pr_key TEXT NOT NULL,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (pr_key, tag)
);
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_key TEXT NOT NULL DEFAULT '',
  config_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
`;

const COLUMN_FOR_FIELD: Readonly<Record<keyof PrUpdate, string>> = {
  title: "title",
  url: "url",
  author: "author",
  state: "state",
  headSha: "head_sha",
  lastReviewedSha: "last_reviewed_sha",
  headAuthor: "head_author",
  ciStatus: "ci_status",
  ciDetail: "ci_detail",
  lastCiResult: "last_ci_result",
  threadsTotal: "threads_total",
  threadsUnresolved: "threads_unresolved",
  summary: "summary",
  triageTag: "triage_tag",
  commentCount: "comment_count",
};

type Row = Record<string, SQLInputValue>;

function rowToPr(row: Row, userTags: string[]): TrackedPr {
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
    userTags,
    addedAt: String(row.added_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToMessage(row: Row): ConversationMessage {
  return {
    id: Number(row.id),
    prKey: String(row.pr_key),
    role: String(row.role) as MessageRole,
    launch: row.launch ? String(row.launch) : undefined,
    reviewer: row.reviewer ? String(row.reviewer) : undefined,
    template: row.template ? String(row.template) : undefined,
    body: String(row.body),
    createdAt: String(row.created_at),
  };
}

function rowToProposal(row: Row): ConfigProposal {
  return {
    id: Number(row.id),
    prKey: String(row.pr_key),
    key: String(row.config_key) as ProposableConfigKey,
    value: JSON.parse(String(row.value_json)) as string | number | string[],
    reason: String(row.reason),
    status: String(row.status) as ProposalStatus,
    createdAt: String(row.created_at),
  };
}

/** Persistent app state in one SQLite database. */
export class Store {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  /**
   * Opens (creating if needed) the state database.
   *
   * @param file Database path, or `:memory:` for an ephemeral store.
   * @param now Clock used for timestamps; injectable for tests.
   */
  constructor(file: string, now: () => Date = () => new Date()) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    this.now = now;
  }

  /** Closes the database. */
  close(): void {
    this.db.close();
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  /**
   * Lists all tracked PRs.
   *
   * @returns PRs sorted by section display order, then position.
   */
  listPrs(): TrackedPr[] {
    const rows: Row[] = this.db.prepare("SELECT * FROM prs ORDER BY position").all() as Row[];
    const tags: Map<string, string[]> = new Map();
    for (const tag of this.db
      .prepare("SELECT pr_key, tag FROM pr_tags ORDER BY created_at, rowid")
      .all() as Row[]) {
      const key: string = String(tag.pr_key);
      tags.set(key, [...(tags.get(key) ?? []), String(tag.tag)]);
    }
    const prs: TrackedPr[] = rows.map((row: Row) => rowToPr(row, tags.get(String(row.key)) ?? []));
    return prs.sort(
      (a: TrackedPr, b: TrackedPr) =>
        SECTION_IDS.indexOf(a.section) - SECTION_IDS.indexOf(b.section) || a.position - b.position,
    );
  }

  /**
   * Looks up one PR.
   *
   * @param key PR key.
   * @returns The PR, or undefined when not tracked.
   */
  getPr(key: string): TrackedPr | undefined {
    const row: Row | undefined = this.db.prepare("SELECT * FROM prs WHERE key = ?").get(key) as
      Row | undefined;
    return row ? rowToPr(row, this.userTags(key)) : undefined;
  }

  private userTags(key: string): string[] {
    const rows: Row[] = this.db
      .prepare("SELECT tag FROM pr_tags WHERE pr_key = ? ORDER BY created_at, rowid")
      .all(key) as Row[];
    return rows.map((row: Row) => String(row.tag));
  }

  /**
   * Adds a user tag to a PR.
   *
   * @param key PR key.
   * @param input Tag as typed; validated by {@link checkUserTag}.
   * @returns The stored tag, or why it was rejected (including an unknown PR).
   */
  addUserTag(key: string, input: string): UserTagCheck {
    const pr: TrackedPr | undefined = this.getPr(key);
    if (!pr) return { ok: false, error: `${key} is not in the queue.` };
    const check: UserTagCheck = checkUserTag(input, pr.userTags, pr.triageTag);
    if (check.ok) {
      this.db
        .prepare("INSERT INTO pr_tags (pr_key, tag, created_at) VALUES (?, ?, ?)")
        .run(key, check.tag, this.timestamp());
    }
    return check;
  }

  /**
   * Removes a user tag from a PR, matching case-insensitively; unknown tags are ignored.
   *
   * @param key PR key.
   * @param tag Tag to remove.
   */
  removeUserTag(key: string, tag: string): void {
    const wanted: string = tag.trim().toLowerCase();
    const stored: string | undefined = this.userTags(key).find((t: string) => t.toLowerCase() === wanted);
    if (stored !== undefined)
      this.db.prepare("DELETE FROM pr_tags WHERE pr_key = ? AND tag = ?").run(key, stored);
  }

  /**
   * Returns the stored comment count used for change detection.
   *
   * @param key PR key.
   * @returns Count, or 0 when unknown.
   */
  getCommentCount(key: string): number {
    const row: Row | undefined = this.db.prepare("SELECT comment_count FROM prs WHERE key = ?").get(key) as
      Row | undefined;
    return row ? Number(row.comment_count) : 0;
  }

  /**
   * Starts tracking a PR at the end of Untriaged.
   *
   * @param pr Initial PR data.
   * @returns The stored PR.
   * @throws Error when the PR is already tracked.
   */
  insertPr(pr: NewPr): TrackedPr {
    const key: string = `${pr.repo}#${pr.number}`;
    const now: string = this.timestamp();
    const row: Row = this.db
      .prepare("SELECT COALESCE(MAX(position) + 1, 0) AS next FROM prs WHERE section = 'untriaged'")
      .get() as Row;
    this.db
      .prepare(
        `INSERT INTO prs (key, repo, number, title, url, author, state, section, position, added_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'untriaged', ?, ?, ?)`,
      )
      .run(key, pr.repo, pr.number, pr.title, pr.url, pr.author, pr.state, Number(row.next), now, now);
    return this.getPr(key) as TrackedPr;
  }

  /**
   * Updates PR fields; unknown keys are ignored.
   *
   * @param key PR key.
   * @param update Fields to change.
   */
  updatePr(key: string, update: PrUpdate): void {
    const assignments: string[] = [];
    const values: SQLInputValue[] = [];
    for (const [field, value] of Object.entries(update)) {
      const column: string | undefined = COLUMN_FOR_FIELD[field as keyof PrUpdate];
      if (column && value !== undefined) {
        assignments.push(`${column} = ?`);
        values.push(value as SQLInputValue);
      }
    }
    if (assignments.length === 0) return;
    assignments.push("updated_at = ?");
    values.push(this.timestamp(), key);
    this.db.prepare(`UPDATE prs SET ${assignments.join(", ")} WHERE key = ?`).run(...values);
  }

  /**
   * Reads the current section order.
   *
   * @returns Keys per section in position order.
   */
  readOrder(): SectionOrder {
    const order: SectionOrder = emptyOrder();
    for (const pr of this.listPrs()) order[pr.section].push(pr.key);
    return order;
  }

  /**
   * Moves a PR within or between sections and renumbers positions contiguously.
   *
   * @param key PR key; unknown keys are ignored.
   * @param toSection Destination section.
   * @param toIndex Destination index within the section (clamped).
   */
  movePr(key: string, toSection: SectionId, toIndex: number): void {
    if (!this.getPr(key)) return;
    const order: SectionOrder = moveInOrder(this.readOrder(), key, toSection, toIndex);
    const update = this.db.prepare("UPDATE prs SET section = ?, position = ? WHERE key = ?");
    const now: string = this.timestamp();
    this.db.exec("BEGIN");
    try {
      for (const section of SECTION_IDS) {
        order[section].forEach((itemKey: string, index: number) => update.run(section, index, itemKey));
      }
      this.db.prepare("UPDATE prs SET updated_at = ? WHERE key = ?").run(now, key);
      this.db.exec("COMMIT");
    } catch (error: unknown) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Returns the Codex thread id for a PR's conversation.
   *
   * @param key PR key.
   * @returns Thread id, or empty when no agent thread exists yet.
   */
  getAgentThreadId(key: string): string {
    const row: Row | undefined = this.db.prepare("SELECT agent_thread_id FROM prs WHERE key = ?").get(key) as
      Row | undefined;
    return row ? String(row.agent_thread_id) : "";
  }

  /**
   * Records the Codex thread id for a PR's conversation.
   *
   * @param key PR key.
   * @param threadId Thread id returned by the agent.
   */
  setAgentThreadId(key: string, threadId: string): void {
    this.db.prepare("UPDATE prs SET agent_thread_id = ? WHERE key = ?").run(threadId, key);
  }

  /**
   * Appends a conversation message.
   *
   * @param prKey PR key.
   * @param role Author category.
   * @param body Markdown body.
   * @returns The stored message.
   */
  addMessage(
    prKey: string,
    role: MessageRole,
    body: string,
    {
      template = "",
      reviewer = "",
      launch = "",
    }: Pick<ConversationMessage, "template" | "reviewer" | "launch"> = {},
  ): ConversationMessage {
    const result = this.db
      .prepare("INSERT INTO messages (pr_key, role, body, created_at) VALUES (?, ?, ?, ?)")
      .run(prKey, role, body, this.timestamp());
    if (template || reviewer || launch)
      this.db
        .prepare("INSERT INTO message_context VALUES (?, ?, ?, ?)")
        .run(result.lastInsertRowid, reviewer, launch, template);
    const row: Row = this.db
      .prepare("SELECT * FROM messages LEFT JOIN message_context ON message_id = id WHERE id = ?")
      .get(result.lastInsertRowid) as Row;
    return rowToMessage(row);
  }

  /**
   * Lists a PR's conversation.
   *
   * @param prKey PR key.
   * @returns Messages in insertion order.
   */
  listMessages(prKey: string): ConversationMessage[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM messages LEFT JOIN message_context ON message_id = id WHERE pr_key = ? ORDER BY id",
        )
        .all(prKey) as Row[]
    ).map(rowToMessage);
  }

  /**
   * Records an agent config proposal as pending.
   *
   * @param prKey Originating PR, or empty.
   * @param key Config key.
   * @param value Proposed value.
   * @param reason Agent's explanation.
   * @returns The stored proposal.
   */
  addProposal(
    prKey: string,
    key: ProposableConfigKey,
    value: string | number | string[],
    reason: string,
  ): ConfigProposal {
    const result = this.db
      .prepare(
        "INSERT INTO proposals (pr_key, config_key, value_json, reason, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(prKey, key, JSON.stringify(value), reason, this.timestamp());
    return this.getProposal(Number(result.lastInsertRowid)) as ConfigProposal;
  }

  /**
   * Looks up a proposal.
   *
   * @param id Proposal id.
   * @returns The proposal, or undefined.
   */
  getProposal(id: number): ConfigProposal | undefined {
    const row: Row | undefined = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as
      Row | undefined;
    return row ? rowToProposal(row) : undefined;
  }

  /**
   * Lists proposals awaiting a decision.
   *
   * @returns Pending proposals, oldest first.
   */
  listPendingProposals(): ConfigProposal[] {
    return (
      this.db.prepare("SELECT * FROM proposals WHERE status = 'pending' ORDER BY id").all() as Row[]
    ).map(rowToProposal);
  }

  /**
   * Records the user's decision on a proposal.
   *
   * @param id Proposal id.
   * @param status New status.
   */
  setProposalStatus(id: number, status: ProposalStatus): void {
    this.db.prepare("UPDATE proposals SET status = ? WHERE id = ?").run(status, id);
  }
}
