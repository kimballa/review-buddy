// SQLite-backed persistence for tracked PRs, their conversations, and agent config proposals.

import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import { readIssueResponses, readIssues } from "./readIssues";
import { readTrackedPrs, rowToPr } from "./readPrs";
import type { Chat, Tip } from "../shared/types";
import { migrate } from "./migrations";
import type { AgentToolCall, ChatDelivery, ReviewAgent } from "./agents/agent";
import type { ReviewSnapshot } from "./reviewWave";
import type { PromptContext } from "./skills";
import { protectDatabaseFiles, protectDatabaseSidecars } from "./statePermissions";
import { limitToolPayload } from "./toolPayload";
import { emptyOrder, moveInOrder } from "../shared/sections";
import type { SectionOrder } from "../shared/sections";
import { reviewerConversationId, SECTION_IDS } from "../shared/types";
import { checkUserTag } from "../shared/userTags";
import type { UserTagCheck } from "../shared/userTags";
import type {
  Issue,
  IssueEvent,
  IssueResponse,
  ConfigProposal,
  ConversationMessage,
  MessageDetails,
  MessageRole,
  PermissionTimeoutNotice,
  PrState,
  ProposableConfigKey,
  ProposalStatus,
  Reviewer,
  ReviewerRequestStatus,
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

const COLUMN_FOR_FIELD: Readonly<Record<keyof PrUpdate, string>> = {
  title: "title",
  url: "url",
  author: "author",
  state: "state",
  headSha: "head_sha",
  baseSha: "base_sha",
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
  reviewUpdateMessageId: "review_update_message_id",
};

type Row = Record<string, SQLInputValue>;

// Tables join on integer ids, while the app names conversations by string key. These take one key.
const CONVERSATION_ID = "(SELECT conversation_id FROM conversation_keys WHERE key = ?)";
const PR_ID = "(SELECT id FROM prs WHERE key = ?)";

// A dispatch without a result may have reached Codex. Restore only pending messages at startup.
const CHAT_DELIVERY: Record<ChatDelivery | "unsent", number> = {
  accepted: 0,
  pending: 1,
  dispatching: 2,
  unsent: 3,
};

interface AutomaticReviewPlan {
  reviewers: Reviewer[];
  context: PromptContext;
  snapshot: ReviewSnapshot;
}

export interface PendingChatReview {
  id: number;
  head: string;
  context: string;
  automaticPlan?: AutomaticReviewPlan;
}

interface DeferredFollowUp {
  activity: string[];
  newRevision: boolean;
  /** Issue state before the first outstanding change, or null for a new finding. */
  issueBaselines?: Record<number, Issue | null>;
}

/** Issue fields and the columns that hold them. */
const ISSUE_COLUMNS = {
  body: "body",
  status: "status",
  resolution: "resolution",
  file: "file",
  line: "line",
  endLine: "end_line",
  priority: "priority",
  code: "code",
  locationHeadSha: "location_head_sha",
} as const satisfies Record<keyof Omit<Issue, "id" | "source">, string>;

function issueValues(data: Omit<Issue, "id" | "source">): SQLInputValue[] {
  return Object.keys(ISSUE_COLUMNS).map((field) => data[field as keyof typeof ISSUE_COLUMNS] ?? null);
}

function sameIssue(before: Issue | null | undefined, after: Issue): boolean {
  if (!before) return false;
  const fields = Object.keys({ ...before, ...after }) as Array<keyof Issue>;
  return fields.every((field) => before[field] === after[field]);
}

const MESSAGE_COLUMNS = `
  id, role, body, created_at, reviewer, launch, reviewer_request, reviewer_request_message_id,
  reviewer_diff, native_thread_id, octet_length(template) > 0 AS has_prompt, tool_call_id,
  octet_length(tool_output) IS NOT NULL AS has_output, issue_id, issue_event,
  review_head, review_base
`;

function rowToMessage(row: Row, prKey: string, pendingToolCalls?: ReadonlySet<string>): ConversationMessage {
  return {
    id: Number(row.id),
    prKey,
    role: String(row.role) as MessageRole,
    launch: row.launch ? String(row.launch) : undefined,
    ...(row.reviewer_request && { reviewerRequest: row.reviewer_request as ReviewerRequestStatus }),
    ...(row.reviewer_request_message_id && {
      reviewerRequestId: Number(row.reviewer_request_message_id),
    }),
    ...(row.issue_id && {
      issueId: Number(row.issue_id),
      issueEvent: row.issue_event as IssueEvent,
    }),
    ...(row.review_head && {
      reviewed: { head: String(row.review_head), base: String(row.review_base ?? "") },
    }),
    ...(row.reviewer_diff && { reviewerDiff: String(row.reviewer_diff) }),
    ...(row.native_thread_id && { nativeThreadId: String(row.native_thread_id) }),
    reviewer: row.reviewer ? String(row.reviewer) : undefined,
    ...(row.has_prompt && { hasPrompt: true }),
    ...(typeof row.tool_call_id === "string" && {
      toolCall: row.has_output
        ? "complete"
        : pendingToolCalls?.has(row.tool_call_id)
          ? "pending"
          : "unavailable",
    }),
    body: String(row.body),
    createdAt: String(row.created_at),
  };
}

const SELECT_PROPOSALS = `
  SELECT proposals.*, coalesce(key, '') AS pr_key
  FROM proposals LEFT JOIN conversation_keys USING (conversation_id)
`;

function rowToProposal(row: Row): ConfigProposal {
  return {
    id: Number(row.id),
    prKey: String(row.pr_key),
    key: String(row.config_key) as ProposableConfigKey,
    value: JSON.parse(String(row.value_json)) as ConfigProposal["value"],
    reason: String(row.reason),
    status: String(row.status) as ProposalStatus,
    createdAt: String(row.created_at),
  };
}

/** Persistent app state in one SQLite database. */
/** A conversation held by an agent platform. */
export interface AgentThread {
  platform: ReviewAgent["platform"];
  /** Id assigned by the platform. */
  id: string;
}

function toAgentThread(row: Row): AgentThread {
  return { platform: String(row.platform) as AgentThread["platform"], id: String(row.thread_id) };
}

export class Store {
  // Only calls observed on a live connection are pending. The saved row can outlive that connection.
  private readonly pendingToolCalls = new Map<string, Set<string>>();

  createChat(key: string): void {
    this.transaction(() => {
      const chat = this.db.prepare("INSERT INTO chats (key) VALUES (?)").run(key);
      this.db.prepare("INSERT INTO conversations (chat_id) VALUES (?)").run(chat.lastInsertRowid);
    });
  }

  setChatDone(key: string, done: boolean): boolean {
    return (
      this.db
        .prepare("UPDATE chats SET done_at = ? WHERE key = ? AND (done_at IS NOT NULL) <> ?")
        .run(done ? this.timestamp() : null, key, Number(done)).changes !== 0
    );
  }

  isDone(key: string): boolean | undefined {
    const row = this.db
      .prepare(
        `SELECT done_at IS NOT NULL AS done FROM chats WHERE key = ?
         UNION ALL SELECT section = 'done' FROM prs WHERE key = ? AND tracked = 1`,
      )
      .get(key, key);
    return row && Boolean(row.done);
  }

  /** Records a thread the platform keeps, so it can be archived and deleted with its conversation. */
  rememberThread(key: string, { platform, id }: AgentThread): void {
    this.db
      .prepare(
        `INSERT INTO agent_threads (conversation_id, platform, thread_id, on_platform)
         SELECT conversation_id, ?, ?, 1 FROM conversation_keys WHERE key = ?
         ON CONFLICT (conversation_id, thread_id)
         DO UPDATE SET on_platform = 1, archived = 0, archive_uncertain = 0 WHERE on_platform = 0`,
      )
      .run(platform, id, key);
  }

  /** Marks a thread that its platform no longer has. Its row stays for the records that refer to it. */
  forgetThread(key: string, threadId: string): void {
    this.db
      .prepare(
        `UPDATE agent_threads SET on_platform = 0, archive_uncertain = 0
         WHERE conversation_id = ${CONVERSATION_ID} AND thread_id = ?`,
      )
      .run(key, threadId);
  }

  /**
   * Lists threads whose archived state should change. Superseded threads stay archived.
   *
   * @param key PR or chat key.
   * @param done Whether the conversation is done.
   * @returns Each thread, with the state it should have.
   */
  threadsNeedingArchiveChange(key: string, done: boolean): Array<AgentThread & { archived: boolean }> {
    return this.db
      .prepare(
        `SELECT * FROM (
           SELECT id, platform, thread_id, archived, archive_uncertain, ?1 OR superseded_at IS NOT NULL AS wanted
           FROM agent_threads WHERE conversation_id = (SELECT conversation_id FROM conversation_keys WHERE key = ?2)
             AND on_platform = 1)
         WHERE archived <> wanted OR archive_uncertain = 1 ORDER BY id`,
      )
      .all(Number(done), key)
      .map((row) => ({ ...toAgentThread(row), archived: Boolean(row.wanted) }));
  }

  threadNeedsRestore(key: string, threadId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM agent_threads WHERE conversation_id = ${CONVERSATION_ID} AND thread_id = ?
         AND on_platform = 1 AND (archived = 1 OR archive_uncertain = 1)`,
      )
      .get(key, threadId);
  }

  beginThreadArchiveChange(key: string, threadId: string): void {
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE agent_threads SET archive_uncertain = 1 WHERE conversation_id = ${CONVERSATION_ID} AND thread_id = ?`,
        )
        .run(key, threadId);
      this.queueThreadArchive(key);
    });
  }

  setThreadArchived(key: string, threadId: string, archived: boolean): void {
    this.db
      .prepare(
        `UPDATE agent_threads SET archived = ?, archive_uncertain = 0
         WHERE conversation_id = ${CONVERSATION_ID} AND thread_id = ?`,
      )
      .run(Number(archived), key, threadId);
  }

  queueThreadArchive(key: string): void {
    this.db
      .prepare(
        `INSERT INTO agent_archive_pending (conversation_id)
         SELECT conversation_id FROM conversation_keys WHERE key = ? ON CONFLICT DO NOTHING`,
      )
      .run(key);
  }

  pendingThreadArchives(): string[] {
    return this.db
      .prepare(
        `SELECT key FROM agent_archive_pending AS pending JOIN conversation_keys USING (conversation_id)
         ORDER BY pending.id`,
      )
      .all()
      .map(({ key }) => String(key));
  }

  threadArchivesToReconcile(): string[] {
    return this.db
      .prepare(
        `SELECT key FROM agent_archive_pending JOIN conversation_keys USING (conversation_id)
         UNION
         SELECT key FROM agent_threads AS thread JOIN conversation_keys USING (conversation_id)
         WHERE on_platform = 1 AND (archived = 0 OR archive_uncertain = 1)
           AND (superseded_at IS NOT NULL
             OR key IN (SELECT key FROM prs WHERE tracked = 1 AND section = 'done'
                        UNION ALL SELECT key FROM chats WHERE done_at IS NOT NULL))`,
      )
      .all()
      .map(({ key }) => String(key));
  }

  finishThreadArchive(key: string): void {
    this.db.prepare(`DELETE FROM agent_archive_pending WHERE conversation_id = ${CONVERSATION_ID}`).run(key);
  }

  listChats(): Chat[] {
    return this.db
      .prepare(
        `SELECT key, done_at IS NOT NULL AS done, coalesce(title, (SELECT substr(body,1,60) FROM messages
                  WHERE conversation_id=conversations.id AND role='user' ORDER BY id LIMIT 1)) AS title
         FROM chats JOIN conversations ON conversations.chat_id = chats.id ORDER BY chats.id DESC`,
      )
      .all()
      .map(({ key, title, done }) => ({
        detached: true,
        key: String(key),
        title: String(title ?? "New conversation").split(/[\r\n]/, 1)[0],
        done: Boolean(done),
      }));
  }

  firstAcceptedChatMessage(key: string): { id: number; body: string } | undefined {
    const message = this.db
      .prepare(
        `SELECT id, body FROM messages
         WHERE conversation_id=${CONVERSATION_ID} AND role='user' AND chat_pending=? ORDER BY id LIMIT 1`,
      )
      .get(key, CHAT_DELIVERY.accepted);
    return message && { id: Number(message.id), body: String(message.body) };
  }

  setChatTitle(key: string, title: string): boolean {
    return (
      this.db.prepare("UPDATE chats SET title=? WHERE key=? AND title IS NULL").run(title, key).changes > 0
    );
  }

  hasChat(key: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM chats WHERE key=?").get(key);
  }

  showTip(key: string, eligible: Tip[], today: string): Tip | null {
    return this.transaction(() => {
      const conversationId = this.conversationId(key);
      if (conversationId === undefined) return null;
      const existing = this.db
        .prepare(
          `SELECT tip,shown_on,dismissed,is_hidden FROM conversation_tips AS shown
           JOIN motd_tips AS tips ON tips.id = shown.motd_tip_id WHERE conversation_id=?`,
        )
        .get(conversationId);
      if (existing)
        return existing.shown_on === today &&
          !existing.dismissed &&
          !existing.is_hidden &&
          eligible.includes(existing.tip as Tip)
          ? (existing.tip as Tip)
          : null;
      for (const tip of eligible) {
        if (
          this.db
            .prepare(
              "UPDATE motd_tips SET last_seen=? WHERE tip=? AND is_hidden=0 AND (last_seen IS NULL OR last_seen<?)",
            )
            .run(today, tip, today).changes
        ) {
          this.db
            .prepare(
              `INSERT INTO conversation_tips (conversation_id, motd_tip_id, shown_on)
               SELECT ?, id, ? FROM motd_tips WHERE tip = ?`,
            )
            .run(conversationId, today, tip);
          return tip;
        }
      }
      return null;
    });
  }

  /** The id that messages and other records shared by PRs and chats refer to. */
  private conversationId(key: string): number | undefined {
    const row = this.db.prepare("SELECT conversation_id FROM conversation_keys WHERE key = ?").get(key);
    return row && Number(row.conversation_id);
  }

  dismissTip(key: string, hide: boolean): void {
    this.transaction(() => {
      this.db
        .prepare(`UPDATE conversation_tips SET dismissed=1 WHERE conversation_id=${CONVERSATION_ID}`)
        .run(key);
      if (hide)
        this.db
          .prepare(
            `UPDATE motd_tips SET is_hidden=1
             WHERE id=(SELECT motd_tip_id FROM conversation_tips WHERE conversation_id=${CONVERSATION_ID})`,
          )
          .run(key);
    });
  }

  listIssues(key: string): Issue[] {
    return readIssues(this.db, key);
  }
  createIssue(key: string, source: string, data: Omit<Issue, "id" | "source">): Issue {
    const result = this.db
      .prepare(
        `INSERT INTO issues (pr_id, source, ${Object.values(ISSUE_COLUMNS).join(", ")})
         VALUES (${PR_ID}, ?, ${Object.values(ISSUE_COLUMNS)
           .map(() => "?")
           .join(", ")})`,
      )
      .run(key, source, ...issueValues(data));
    return { ...data, id: Number(result.lastInsertRowid), source };
  }
  editIssue(key: string, previous: Issue, data: Omit<Issue, "id" | "source">): Issue {
    const { id, source } = previous;
    const columns = Object.values(ISSUE_COLUMNS);
    const result = this.db
      .prepare(
        `UPDATE issues SET ${columns.map((column) => `${column} = ?`).join(", ")}
         WHERE pr_id = ${PR_ID} AND id = ? AND ${columns.map((column) => `${column} IS ?`).join(" AND ")}`,
      )
      .run(...issueValues(data), key, id, ...issueValues(previous));
    if (!result.changes) throw new Error("Issue changed. Refresh and try again.");
    return { ...data, id, source };
  }

  /** The tracked PR an issue was filed on. */
  issuePr(id: number): string | undefined {
    const row = this.db
      .prepare("SELECT key FROM prs WHERE tracked = 1 AND id = (SELECT pr_id FROM issues WHERE id = ?)")
      .get(id);
    return row && String(row.key);
  }

  issueResponses(key: string): IssueResponse[] {
    return readIssueResponses(this.db, key);
  }

  addIssueResponse(key: string, issueId: number, message: string, headSha: string): number {
    const result = this.db
      .prepare(
        `INSERT INTO issue_responses (issue_id, message, head_sha)
         SELECT id, ?, ? FROM issues WHERE id = ? AND pr_id = ${PR_ID}`,
      )
      .run(message, headSha, issueId, key);
    if (!result.changes) throw new Error("Issue not found.");
    return Number(result.lastInsertRowid);
  }

  /** Records the outcome of a pending response; a finished one keeps its first outcome. */
  finishIssueResponse(id: number, status: "answered" | "failed", reply: string): void {
    this.db
      .prepare("UPDATE issue_responses SET status=?, reply=? WHERE id=? AND status='pending'")
      .run(status, reply, id);
  }

  private constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => Date,
  ) {}

  /**
   * Opens (creating if needed) the state database.
   *
   * @param file Database path, or `:memory:` for an ephemeral store.
   * @param now Clock used for timestamps; injectable for tests.
   */
  static async open(file: string, now: () => Date = () => new Date()): Promise<Store> {
    if (file !== ":memory:") protectDatabaseFiles(file);
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      await migrate(db);
      if (file !== ":memory:") protectDatabaseSidecars(file);
      return new Store(db, now);
    } catch (error) {
      db.close();
      throw error;
    }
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
    return readTrackedPrs(this.db);
  }

  /**
   * Looks up one PR.
   *
   * @param key PR key.
   * @returns The PR, or undefined when not tracked.
   */
  getPr(key: string): TrackedPr | undefined {
    const row: Row | undefined = this.db
      .prepare("SELECT * FROM prs WHERE key = ? AND tracked = 1")
      .get(key) as Row | undefined;
    return row ? rowToPr(row, this.userTags(key)) : undefined;
  }

  stopTracking(key: string): void {
    this.transaction(() => {
      const row = this.db
        .prepare(
          `UPDATE prs SET tracked=0, done_at=?, first_look_pending=0
           WHERE key=? AND tracked=1 RETURNING section,position`,
        )
        .get(this.timestamp(), key);
      if (!row) return;
      this.db
        .prepare("UPDATE prs SET position = position - 1 WHERE tracked = 1 AND section = ? AND position > ?")
        .run(row.section, row.position);
      this.clearPendingWork(key, "retry", "Tracking stopped.");
    });
    this.pendingToolCalls.delete(key);
  }

  /** Drops everything a PR has paused, queued or waiting for a retry. */
  private clearPendingWork(key: string, requests: "retry" | "completed", response: string): void {
    this.db
      .prepare(
        `UPDATE prs SET turns_paused=0, deferred_follow_up=NULL, reviewer_selection_retry_sha='',
           reviewer_selection_retry_patch='', reviewer_selection_retry_message_id=NULL WHERE key=?`,
      )
      .run(key);
    // Closing requests for good also closes those the user has not answered.
    const open =
      requests === "completed" ? "('pending', 'queued', 'running', 'retry')" : "('queued', 'running')";
    this.db
      .prepare(
        `UPDATE messages SET reviewer_request = ?
         WHERE conversation_id = ${CONVERSATION_ID} AND reviewer_request IN ${open}`,
      )
      .run(requests, key);
    this.db.prepare(`DELETE FROM pending_chat_reviews WHERE pr_id=${PR_ID}`).run(key);
    this.db
      .prepare(
        `UPDATE issue_responses SET status='failed', reply=?
         WHERE issue_id IN (SELECT id FROM issues WHERE pr_id=${PR_ID}) AND status='pending'`,
      )
      .run(response, key);
    this.db
      .prepare(
        `UPDATE messages SET chat_pending=0 WHERE conversation_id=${CONVERSATION_ID} AND chat_pending IN (1,2)`,
      )
      .run(key);
  }

  patchFiles(key: string): string[] {
    return this.db
      .prepare(`SELECT path FROM patch_files WHERE pr_id=${PR_ID}`)
      .all(key)
      .map(({ path }) => String(path));
  }

  lastPatchIncomplete(key: string): boolean {
    return (
      this.db.prepare("SELECT last_patch_incomplete FROM prs WHERE key=?").get(key)?.last_patch_incomplete ===
      1
    );
  }

  setLastPatchIncomplete(key: string, incomplete: boolean): void {
    this.db.prepare("UPDATE prs SET last_patch_incomplete=? WHERE key=?").run(Number(incomplete), key);
  }

  rememberPatchFile(key: string, path: string): void {
    this.db
      .prepare(`INSERT INTO patch_files(pr_id,path) VALUES(${PR_ID},?) ON CONFLICT DO NOTHING`)
      .run(key, path);
  }

  forgetPatchFile(key: string, path: string): void {
    this.db.prepare(`DELETE FROM patch_files WHERE pr_id=${PR_ID} AND path=?`).run(key, path);
  }

  /** Reuse the original key, including legacy repository casing, and its local history. */
  restorePr(key: string): TrackedPr | undefined {
    const restored = this.db
      .prepare(
        `UPDATE prs SET tracked = 1, done_at = CASE WHEN section = 'done' THEN ? END
         WHERE key = ? COLLATE NOCASE AND tracked = 0 RETURNING key`,
      )
      .get(this.timestamp(), key);
    return restored ? this.getPr(String(restored.key)) : undefined;
  }

  viewReviewUpdate(key: string, messageId: number): boolean {
    return !!this.db
      .prepare(
        "UPDATE prs SET review_update_message_id=NULL WHERE key=? AND tracked=1 AND review_update_message_id=?",
      )
      .run(key, messageId).changes;
  }

  unseenPermissionTimeouts(): PermissionTimeoutNotice[] {
    return this.db
      .prepare(
        `SELECT id, key, reviewer, native_thread_id
         FROM message_entries JOIN conversation_keys USING (conversation_id)
         WHERE unseen_permission_timeout = 1 ORDER BY id`,
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        key: String(row.key),
        conversationId: row.reviewer
          ? reviewerConversationId(
              String(row.reviewer),
              row.native_thread_id ? String(row.native_thread_id) : undefined,
            )
          : "",
      }));
  }

  viewPermissionTimeout(id: number): boolean {
    return !!this.db
      .prepare(
        "UPDATE messages SET unseen_permission_timeout = 0 WHERE id = ? AND unseen_permission_timeout = 1",
      )
      .run(id).changes;
  }

  private userTags(key: string): string[] {
    const rows: Row[] = this.db
      .prepare(`SELECT tag FROM pr_tags WHERE pr_id = ${PR_ID} ORDER BY created_at, id`)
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
        .prepare(`INSERT INTO pr_tags (pr_id, tag, created_at) VALUES (${PR_ID}, ?, ?)`)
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
      this.db.prepare(`DELETE FROM pr_tags WHERE pr_id = ${PR_ID} AND tag = ?`).run(key, stored);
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
      .prepare(
        "SELECT COALESCE(MAX(position) + 1, 0) AS next FROM prs WHERE tracked = 1 AND section = 'untriaged'",
      )
      .get() as Row;
    this.transaction(() => {
      const inserted = this.db
        .prepare(
          `INSERT INTO prs (repo, number, title, url, author, state, section, position, added_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'untriaged', ?, ?, ?)`,
        )
        .run(pr.repo, pr.number, pr.title, pr.url, pr.author, pr.state, Number(row.next), now, now);
      this.db.prepare("INSERT INTO conversations (pr_id) VALUES (?)").run(inserted.lastInsertRowid);
    });
    return this.getPr(key) as TrackedPr;
  }

  setFirstLookPending(key: string, pending: boolean): void {
    this.db.prepare("UPDATE prs SET first_look_pending=? WHERE key=?").run(Number(pending), key);
  }

  pendingFirstLooks(): string[] {
    return this.db
      .prepare("SELECT key FROM prs WHERE tracked=1 AND first_look_pending=1 ORDER BY added_at")
      .all()
      .map(({ key }) => String(key));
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
    const from: SectionId | undefined = this.getPr(key)?.section;
    if (!from) return;
    const order: SectionOrder = moveInOrder(this.readOrder(), key, toSection, toIndex);
    const update = this.db.prepare("UPDATE prs SET section = ?, position = ? WHERE key = ?");
    const now: string = this.timestamp();
    this.transaction(() => {
      for (const section of SECTION_IDS) {
        order[section].forEach((itemKey: string, index: number) => update.run(section, index, itemKey));
      }
      this.db.prepare("UPDATE prs SET updated_at = ? WHERE key = ?").run(now, key);
      // Reordering within Done keeps the time the PR entered it.
      if (toSection !== "done") this.db.prepare("UPDATE prs SET done_at = NULL WHERE key = ?").run(key);
      else if (from !== "done") this.db.prepare("UPDATE prs SET done_at = ? WHERE key = ?").run(now, key);
    });
  }

  /**
   * Lists PRs that entered Done, or stopped being tracked, before a cutoff.
   *
   * @param cutoff ISO timestamp.
   * @returns PR and chat keys.
   */
  expiredConversations(cutoff: string): string[] {
    return this.db
      .prepare("SELECT key FROM prs WHERE done_at < ? UNION ALL SELECT key FROM chats WHERE done_at < ?")
      .all(cutoff, cutoff)
      .map(({ key }) => String(key));
  }

  /**
   * Permanently deletes a PR or chat with its messages, issues, and other local records,
   * and queues its agent threads for deletion.
   *
   * @param key PR or chat key.
   */
  deleteConversation(key: string): void {
    this.transaction(() => {
      const conversationId = this.conversationId(key);
      if (conversationId === undefined) return;
      const { pr_id: prId, chat_id: chatId } = this.db
        .prepare("SELECT pr_id, chat_id FROM conversations WHERE id = ?")
        .get(conversationId) as Row;
      // These rows point back at rows deleted below.
      this.db
        .prepare(
          "UPDATE prs SET review_update_message_id=NULL, reviewer_selection_retry_message_id=NULL WHERE id=?",
        )
        .run(prId);
      this.db
        .prepare("UPDATE conversations SET agent_thread_id=NULL, history_after_message_id=NULL WHERE id=?")
        .run(conversationId);
      // Newest first, so subagent threads go before the thread that started them.
      this.db
        .prepare(
          `INSERT OR IGNORE INTO agent_delete_pending (platform, thread_id)
           SELECT platform, thread_id FROM agent_threads WHERE conversation_id = ? AND on_platform = 1
           ORDER BY id DESC`,
        )
        .run(conversationId);
      this.db
        .prepare("DELETE FROM issue_responses WHERE issue_id IN (SELECT id FROM issues WHERE pr_id = ?)")
        .run(prId);
      for (const table of ["pending_chat_reviews", "patch_files", "pr_tags"]) {
        this.db.prepare(`DELETE FROM ${table} WHERE pr_id = ?`).run(prId);
      }
      // Rows that refer to others go first.
      this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(conversationId);
      this.db.prepare("DELETE FROM issues WHERE pr_id = ?").run(prId);
      for (const table of [
        "reviewers",
        "proposals",
        "agent_threads",
        "agent_archive_pending",
        "conversation_tips",
      ]) {
        this.db.prepare(`DELETE FROM ${table} WHERE conversation_id = ?`).run(conversationId);
      }
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(conversationId);
      this.db.prepare("DELETE FROM prs WHERE id = ?").run(prId);
      this.db.prepare("DELETE FROM chats WHERE id = ?").run(chatId);
    });
    this.pendingToolCalls.delete(key);
  }

  threadsToDelete(): AgentThread[] {
    return this.db
      .prepare("SELECT platform, thread_id FROM agent_delete_pending ORDER BY id")
      .all()
      .map(toAgentThread);
  }

  finishThreadDelete(threadId: string): void {
    this.db.prepare("DELETE FROM agent_delete_pending WHERE thread_id = ?").run(threadId);
  }

  /**
   * Returns the agent thread a conversation continues in.
   *
   * @param key PR or chat key.
   * @returns The thread, or undefined when none exists yet.
   */
  getAgentThread(key: string): AgentThread | undefined {
    const row: Row | undefined = this.db
      .prepare(
        `SELECT platform, thread_id FROM conversations
         JOIN agent_threads ON agent_threads.id = conversations.agent_thread_id
         WHERE conversations.id = ${CONVERSATION_ID}`,
      )
      .get(key) as Row | undefined;
    return row && toAgentThread(row);
  }

  /**
   * Records the agent thread a conversation continues in. Its threads on other platforms miss what
   * happens from here on, so they are superseded and queued for archiving.
   *
   * @param key PR or chat key.
   * @param thread Thread the agent used, or undefined to start a new one next time.
   * @returns Whether the conversation moved from another platform.
   */
  setAgentThread(key: string, thread: AgentThread | undefined): boolean {
    return this.transaction(() => {
      if (thread) {
        this.db
          .prepare(
            `INSERT INTO agent_threads (conversation_id, platform, thread_id)
             SELECT conversation_id, ?, ? FROM conversation_keys WHERE key = ?
             ON CONFLICT (conversation_id, thread_id) DO UPDATE SET superseded_at = NULL`,
          )
          .run(thread.platform, thread.id, key);
      }
      this.db
        .prepare(
          `UPDATE conversations SET agent_thread_id =
             (SELECT id FROM agent_threads WHERE conversation_id = conversations.id AND thread_id = ?)
           WHERE id = ${CONVERSATION_ID}`,
        )
        .run(thread?.id ?? null, key);
      return !!thread && this.supersedeThreads(key, thread.platform);
    });
  }

  /** Supersedes a conversation's threads, except those on `keep`, and queues them for archiving. */
  private supersedeThreads(key: string, keep = ""): boolean {
    const { changes } = this.db
      .prepare(
        `UPDATE agent_threads SET superseded_at = ?
         WHERE conversation_id = ${CONVERSATION_ID} AND platform <> ? AND superseded_at IS NULL`,
      )
      .run(this.timestamp(), key, keep);
    if (changes) this.queueThreadArchive(key);
    return changes > 0;
  }

  /**
   * Starts a PR's review over. Its messages stay, but agents are sent only what follows `note`, and
   * its threads are superseded. Issues, tags and the section are unchanged.
   *
   * @param key PR key.
   * @param note Message that marks the reset.
   */
  resetConversation(key: string, note: string): void {
    this.transaction(() => {
      this.supersedeThreads(key);
      this.clearPendingWork(key, "completed", "The reviewer reset this conversation. Respond again.");
      const { id } = this.addMessage(key, "activity", note);
      this.db
        .prepare(
          `UPDATE conversations SET agent_thread_id = NULL, history_after_message_id = ?
           WHERE id = ${CONVERSATION_ID}`,
        )
        .run(id, key);
      this.db
        .prepare(
          `UPDATE prs SET last_reviewed_sha = '', last_patch_incomplete = 0, review_update_message_id = NULL,
             first_look_pending = 1 WHERE key = ?`,
        )
        .run(key);
    });
  }

  /** Newest message that a reset left out of what agents are sent, or 0. */
  historyAfter(key: string): number {
    const row = this.db
      .prepare(`SELECT history_after_message_id AS id FROM conversations WHERE id = ${CONVERSATION_ID}`)
      .get(key);
    return Number(row?.id ?? 0);
  }

  pausedTurns(): string[] {
    return this.db
      .prepare(
        "SELECT key FROM prs WHERE tracked=1 AND turns_paused=1 UNION ALL SELECT key FROM chats WHERE turns_paused=1",
      )
      .all()
      .map(({ key }) => String(key));
  }

  setTurnsPaused(key: string, paused: boolean): void {
    this.db
      .prepare(
        key.startsWith("chat:")
          ? "UPDATE chats SET turns_paused=? WHERE key=?"
          : "UPDATE prs SET turns_paused=? WHERE key=? AND tracked=1",
      )
      .run(Number(paused), key);
  }

  submitChat(key: string, body: string): ConversationMessage {
    return this.transaction(() => {
      const message = this.addMessage(key, "user", body);
      this.db.prepare("UPDATE messages SET chat_pending=1 WHERE id=?").run(message.id);
      this.setTurnsPaused(key, false);
      return message;
    });
  }

  pendingChatMessages(): Array<Pick<ConversationMessage, "prKey" | "id" | "body">> {
    return this.db
      .prepare(
        `SELECT k.key, m.id, m.body FROM messages m JOIN conversation_keys k USING (conversation_id)
         WHERE m.chat_pending=1
           AND k.key IN (SELECT key FROM prs WHERE tracked=1 UNION ALL SELECT key FROM chats)
         ORDER BY m.id`,
      )
      .all()
      .map(({ key, id, body }) => ({ prKey: String(key), id: Number(id), body: String(body) }));
  }

  setChatDelivery(key: string, ids: number[], delivery: ChatDelivery | "unsent"): void {
    this.transaction(() => {
      const update = this.db.prepare(
        `UPDATE messages SET chat_pending=? WHERE conversation_id=${CONVERSATION_ID} AND id=?`,
      );
      for (const id of ids) update.run(CHAT_DELIVERY[delivery], key, id);
    });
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
      template,
      reviewer,
      launch,
      reviewerRequest,
      reviewerRequestId,
      reviewerDiff,
      reviewHead,
      reviewBase,
      reviewStatus,
      nativeThreadId,
      issueId,
      issueEvent,
      unseenPermissionTimeout = false,
    }: Pick<
      ConversationMessage,
      | "reviewer"
      | "launch"
      | "reviewerRequest"
      | "reviewerRequestId"
      | "reviewerDiff"
      | "nativeThreadId"
      | "issueId"
      | "issueEvent"
    > & {
      template?: string;
      reviewHead?: string;
      /** Base of the comparison the author read; see `ReviewedDiff`. */
      reviewBase?: string;
      unseenPermissionTimeout?: boolean;
      reviewStatus?: "running" | "completed" | "failed" | "interrupted" | "stopped" | "idle" | "connected";
    } = {},
  ): ConversationMessage {
    return this.transaction(() => {
      const conversationId = this.requireConversation(prKey);
      const [reviewerId, launchedId] = this.reviewerIds(conversationId, nativeThreadId, reviewer, launch);
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO messages (conversation_id, role, body, created_at, reviewer_id, launched_reviewer_id,
             template, reviewer_request, reviewer_request_message_id, reviewer_diff, review_head,
             review_base, review_status, unseen_permission_timeout, issue_id, issue_event)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          conversationId,
          role,
          // A native launch card is worded from the reviewer's current name.
          nativeThreadId && launch ? "" : body,
          this.timestamp(),
          reviewerId,
          launchedId,
          template ?? null,
          reviewerRequest ?? null,
          reviewerRequestId ?? null,
          reviewerDiff ?? null,
          reviewHead || null,
          reviewBase || null,
          reviewStatus ?? null,
          Number(unseenPermissionTimeout),
          issueId ?? null,
          issueEvent ?? null,
        );
      const row = this.db
        .prepare(`SELECT ${MESSAGE_COLUMNS} FROM message_entries WHERE id = ?`)
        .get(lastInsertRowid) as Row;
      return rowToMessage(row, prKey);
    });
  }

  private requireConversation(key: string): number {
    const id = this.conversationId(key);
    if (id === undefined) throw new Error(`${key} has no conversation.`);
    return id;
  }

  /** Ids of the reviewers a message is from and launches, adding any not seen before. */
  private reviewerIds(
    conversationId: number,
    nativeThreadId: string | undefined,
    ...names: Array<string | undefined>
  ): Array<number | null> {
    let threadRow: number | null = null;
    if (nativeThreadId) {
      if (!names.some(Boolean)) throw new Error("A native thread message needs a reviewer.");
      this.db
        .prepare(
          // Only Codex reports the subagents it starts itself.
          "INSERT INTO agent_threads (conversation_id, platform, thread_id) VALUES (?, 'codex', ?) ON CONFLICT DO NOTHING",
        )
        .run(conversationId, nativeThreadId);
      threadRow = Number(
        this.db
          .prepare("SELECT id FROM agent_threads WHERE conversation_id = ? AND thread_id = ?")
          .get(conversationId, nativeThreadId)?.id,
      );
    }
    return names.map((name) => {
      if (!name) return null;
      // A native thread has one reviewer, whose name only renameNativeReviewer changes.
      this.db
        .prepare(
          "INSERT INTO reviewers (conversation_id, agent_thread_id, name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        )
        .run(conversationId, threadRow, name);
      const row =
        threadRow === null
          ? this.db
              .prepare(
                "SELECT id FROM reviewers WHERE conversation_id = ? AND name = ? AND agent_thread_id IS NULL",
              )
              .get(conversationId, name)
          : this.db.prepare("SELECT id FROM reviewers WHERE agent_thread_id = ?").get(threadRow);
      return Number(row?.id);
    });
  }

  /** Records a tool start or fills in the existing entry when the call finishes. */
  recordToolActivity(
    prKey: string,
    description: string,
    call: AgentToolCall | undefined,
    { reviewer, nativeThreadId }: Pick<ConversationMessage, "reviewer" | "nativeThreadId">,
  ): void {
    if (!call) {
      this.addMessage(prKey, "tool", description, { reviewer, nativeThreadId });
      return;
    }
    if (call.disconnected) {
      this.pendingToolCalls.get(prKey)?.delete(call.id);
      return;
    }
    const { changes } = this.transaction(() => {
      const conversationId = this.requireConversation(prKey);
      const [reviewerId] = this.reviewerIds(conversationId, nativeThreadId, reviewer);
      return this.db
        .prepare(
          `INSERT INTO messages
             (conversation_id, role, body, created_at, reviewer_id, tool_call_id, tool_input, tool_output)
           VALUES (?, 'tool', ?, ?, ?, ?, ?, ?)
           ON CONFLICT(conversation_id, tool_call_id) WHERE tool_call_id IS NOT NULL
           DO UPDATE SET tool_input = excluded.tool_input, tool_output = excluded.tool_output
           WHERE messages.tool_output IS NULL OR excluded.tool_output IS NOT NULL`,
        )
        .run(
          conversationId,
          description,
          this.timestamp(),
          reviewerId,
          call.id,
          limitToolPayload(call.input),
          call.output === undefined ? null : limitToolPayload(call.output),
        );
    });
    if (call.output !== undefined) {
      this.pendingToolCalls.get(prKey)?.delete(call.id);
    } else if (changes) {
      const pending = this.pendingToolCalls.get(prKey) ?? new Set<string>();
      pending.add(call.id);
      this.pendingToolCalls.set(prKey, pending);
    }
  }

  /**
   * Lists a PR's conversation.
   *
   * @param prKey PR key.
   * @returns Messages in insertion order.
   */
  listMessages(prKey: string, mainHistory = false): ConversationMessage[] {
    // Active, queued and unsent user batches must never be replayed as backscroll.
    const historyFilter = mainHistory ? " AND reviewer_id IS NULL AND chat_pending=0 AND id > ?" : "";
    const pending = this.pendingToolCalls.get(prKey);
    return this.db
      .prepare(
        `SELECT ${MESSAGE_COLUMNS} FROM message_entries
         WHERE conversation_id = ${CONVERSATION_ID}${historyFilter} ORDER BY id`,
      )
      .all(prKey, ...(mainHistory ? [this.historyAfter(prKey)] : []))
      .map((row) => rowToMessage(row, prKey, pending));
  }

  /** Loads one disclosure panel within its owning conversation. */
  messageDetails(prKey: string, id: number): MessageDetails | null {
    const row = this.db
      .prepare(
        `SELECT template, tool_input, tool_output FROM messages WHERE conversation_id = ${CONVERSATION_ID} AND id = ?`,
      )
      .get(prKey, id);
    if (typeof row?.tool_input === "string")
      return {
        toolCall: {
          input: row.tool_input,
          output: typeof row.tool_output === "string" ? row.tool_output : undefined,
        },
      };
    return typeof row?.template === "string" && row.template ? { prompt: row.template } : null;
  }

  /** Updates a native reviewer's label across its existing activity and replies. */
  renameNativeReviewer(prKey: string, nativeThreadId: string, label: string): void {
    this.db
      .prepare(
        `UPDATE reviewers SET name = ? WHERE agent_thread_id =
           (SELECT id FROM agent_threads WHERE conversation_id = ${CONVERSATION_ID} AND thread_id = ?)`,
      )
      .run(label, prKey, nativeThreadId);
  }

  /** Advances a reviewer request only if it is still in the expected state. */
  changeReviewerRequest(
    prKey: string,
    id: number,
    from: ReviewerRequestStatus,
    to: ReviewerRequestStatus,
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE messages SET reviewer_request = ?
         WHERE conversation_id = ${CONVERSATION_ID} AND id = ? AND reviewer_request = ?`,
      )
      .run(to, prKey, id, from);
    return result.changes === 1;
  }

  /** Moves one reviewer from a pending group into its own approved request. */
  splitReviewerRequest(
    prKey: string,
    id: number,
    remainingBody: string,
    selectedBody: string,
    approval: string,
  ): number | undefined {
    return this.transaction(() => {
      const updated = this.db
        .prepare(
          `UPDATE messages SET body = ?
           WHERE conversation_id = ${CONVERSATION_ID} AND id = ? AND reviewer_request = 'pending'`,
        )
        .run(remainingBody, prKey, id);
      if (updated.changes !== 1) return undefined;
      const request = this.addMessage(prKey, "agent", selectedBody, { reviewerRequest: "queued" });
      this.addMessage(prKey, "user", approval, { reviewerRequestId: request.id });
      return request.id;
    });
  }

  /** Records approval and its retry boundary together before scheduling reviewer work. */
  approveReviewerRequest(prKey: string, id: number, from: "pending" | "retry", body: string): boolean {
    return this.transaction(() => {
      const approved = this.changeReviewerRequest(prKey, id, from, "queued");
      if (approved) this.addMessage(prKey, "user", body, { reviewerRequestId: id });
      return approved;
    });
  }

  /** Commits synchronous store changes as a unit, including callers that nest writes. */
  transaction<T>(write: () => T): T {
    this.db.exec("SAVEPOINT reviewbuddy_write");
    try {
      const result = write();
      this.db.exec("RELEASE reviewbuddy_write");
      return result;
    } catch (error: unknown) {
      this.db.exec("ROLLBACK TO reviewbuddy_write; RELEASE reviewbuddy_write");
      throw error;
    }
  }

  canRetryReviewerSelection(key: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM prs WHERE key=? AND tracked=1 AND reviewer_selection_retry_sha<>'' AND reviewer_selection_retry_sha=last_reviewed_sha",
      )
      .get(key);
  }

  reviewerSelectionRetry(key: string): { head: string; patchHash: string; requestId?: number } | undefined {
    const row = this.db
      .prepare(
        `SELECT reviewer_selection_retry_sha AS head, reviewer_selection_retry_patch AS patch_hash,
                reviewer_selection_retry_message_id AS request_id
           FROM prs WHERE key=? AND tracked=1 AND reviewer_selection_retry_sha<>''`,
      )
      .get(key);
    if (!row) return undefined;
    return {
      head: String(row.head),
      patchHash: String(row.patch_hash),
      ...(row.request_id != null && { requestId: Number(row.request_id) }),
    };
  }

  setReviewerSelectionRetry(key: string, head: string, patchHash = ""): void {
    this.db
      .prepare(
        `UPDATE prs SET reviewer_selection_retry_sha=?, reviewer_selection_retry_patch=?,
           reviewer_selection_retry_message_id=NULL WHERE key=?`,
      )
      .run(head, patchHash, key);
  }

  queueReviewerSelectionRetry(key: string, body: string): number | undefined {
    return this.transaction(() => {
      const retry = this.reviewerSelectionRetry(key);
      if (!retry?.patchHash || retry.requestId !== undefined || !this.canRetryReviewerSelection(key)) return;
      const { id } = this.addMessage(key, "user", body);
      this.db.prepare("UPDATE prs SET reviewer_selection_retry_message_id=? WHERE key=?").run(id, key);
      return id;
    });
  }

  finishReviewerSelectionAttempt(key: string, id: number, superseded = false): void {
    const clearFailure = superseded
      ? "reviewer_selection_retry_sha='', reviewer_selection_retry_patch='', "
      : "";
    this.db
      .prepare(
        `UPDATE prs SET ${clearFailure}reviewer_selection_retry_message_id=NULL
         WHERE key=? AND reviewer_selection_retry_message_id=?`,
      )
      .run(key, id);
  }

  unfinishedReviewerSelections(): Array<{ key: string; id: number }> {
    return this.db
      .prepare(
        `SELECT key, reviewer_selection_retry_message_id AS id FROM prs
         WHERE tracked=1 AND reviewer_selection_retry_message_id IS NOT NULL`,
      )
      .all()
      .map((row) => ({ key: String(row.key), id: Number(row.id) }));
  }

  beginChatReview(key: string, head: string, context: string, automaticPlan?: AutomaticReviewPlan): number {
    return this.transaction(() => {
      const request = this.addMessage(
        key,
        "activity",
        "Reviewing " + head.slice(0, 7) + " with specialists.",
      );
      this.db
        .prepare(
          `INSERT INTO pending_chat_reviews(pr_id,message_id,head_sha,context,automatic_plan)
           VALUES(${PR_ID},?,?,?,?)`,
        )
        .run(key, request.id, head, context, automaticPlan ? JSON.stringify(automaticPlan) : null);
      return request.id;
    });
  }

  pendingChatReview(key: string): PendingChatReview | undefined {
    const row = this.db.prepare(`SELECT * FROM pending_chat_reviews WHERE pr_id=${PR_ID}`).get(key);
    return row
      ? {
          id: Number(row.message_id),
          head: String(row.head_sha),
          context: String(row.context),
          ...(row.automatic_plan && {
            automaticPlan: JSON.parse(String(row.automatic_plan)) as AutomaticReviewPlan,
          }),
        }
      : undefined;
  }

  updateAutomaticReviewPlan(
    key: string,
    id: number,
    previous: AutomaticReviewPlan,
    reviewers: Reviewer[],
  ): void {
    const updated = this.db
      .prepare(
        `UPDATE pending_chat_reviews SET automatic_plan=?
         WHERE pr_id=${PR_ID} AND message_id=? AND automatic_plan=?`,
      )
      .run(JSON.stringify({ ...previous, reviewers }), key, id, JSON.stringify(previous));
    if (!updated.changes) throw new Error("The saved specialist plan changed. Try again.");
  }

  finishChatReview(key: string, id: number): void {
    this.db.prepare(`DELETE FROM pending_chat_reviews WHERE pr_id=${PR_ID} AND message_id=?`).run(key, id);
  }

  deferredFollowUp(key: string): DeferredFollowUp | undefined {
    const row = this.db.prepare("SELECT deferred_follow_up FROM prs WHERE key=?").get(key);
    return row?.deferred_follow_up
      ? (JSON.parse(String(row.deferred_follow_up)) as DeferredFollowUp)
      : undefined;
  }

  deferFollowUp(
    key: string,
    activity: string[],
    newRevision: boolean,
    issueChange?: { before?: Issue; after: Issue },
  ): DeferredFollowUp | undefined {
    if (issueChange && sameIssue(issueChange.before, issueChange.after)) return undefined;
    return this.transaction(() => {
      const previous = this.deferredFollowUp(key);
      const next: DeferredFollowUp = {
        ...previous,
        activity: [...(previous?.activity ?? []), ...activity],
        newRevision: !!previous?.newRevision || newRevision,
      };
      if (issueChange) {
        const { before, after } = issueChange;
        const baselines = next.issueBaselines ?? {};
        const baseline = Object.hasOwn(baselines, after.id) ? baselines[after.id] : (before ?? null);
        if (sameIssue(baseline, after)) delete baselines[after.id];
        else baselines[after.id] = baseline;
        if (Object.keys(baselines).length) next.issueBaselines = baselines;
        else delete next.issueBaselines;
      }
      this.db.prepare("UPDATE prs SET deferred_follow_up=? WHERE key=?").run(JSON.stringify(next), key);
      return next;
    });
  }

  finishDeferredFollowUp(key: string, review: DeferredFollowUp): void {
    this.db
      .prepare("UPDATE prs SET deferred_follow_up=NULL WHERE key=? AND deferred_follow_up=?")
      .run(key, JSON.stringify(review));
  }

  /** Lists approved requests with unfinished review work. */
  unfinishedReviewerRequests(): Array<{ prKey: string; id: number }> {
    return this.db
      .prepare(
        `SELECT key, message_id AS id FROM pending_chat_reviews
           JOIN prs ON prs.id = pending_chat_reviews.pr_id WHERE tracked=1
         UNION ALL
         SELECT key, id FROM messages JOIN conversation_keys USING (conversation_id)
         WHERE reviewer_request IN ('queued', 'running')`,
      )
      .all()
      .map((row) => ({ prKey: String(row.key), id: Number(row.id) }));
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
    value: ConfigProposal["value"],
    reason: string,
  ): ConfigProposal {
    const result = this.db
      .prepare(
        `INSERT INTO proposals (conversation_id, config_key, value_json, reason, created_at)
         VALUES (${CONVERSATION_ID}, ?, ?, ?, ?)`,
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
    const row: Row | undefined = this.db.prepare(`${SELECT_PROPOSALS} WHERE id = ?`).get(id) as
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
      this.db
        .prepare(
          `${SELECT_PROPOSALS} WHERE status = 'pending'
             AND coalesce(key, '') NOT IN (SELECT key FROM prs WHERE tracked = 0) ORDER BY id`,
        )
        .all() as Row[]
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
