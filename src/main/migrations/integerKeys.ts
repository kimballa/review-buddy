import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";
import { log } from "../log";

/**
 * Replaces a table with a new definition, copying its rows.
 *
 * @param db Database, with foreign keys off.
 * @param table Table to replace.
 * @param definition Column and constraint list of the new table.
 * @param columns Columns of the new table that `select` provides.
 * @param select Query over the old table returning the rows to keep.
 */
function rebuild(db: DatabaseSync, table: string, definition: string, columns: string, select: string): void {
  const count = (): number => Number(db.prepare(`SELECT count(*) AS rows FROM ${table}`).get()?.rows);
  const before: number = count();
  // Dropping a table forgets its AUTOINCREMENT high-water mark, which would let ids be reused.
  const sequence = db.prepare("SELECT seq FROM main.sqlite_sequence WHERE name = ?").get(table)?.seq;
  db.exec(`
    CREATE TABLE ${table}_new (${definition});
    INSERT INTO ${table}_new (${columns}) ${select};
    DROP TABLE ${table};
    ALTER TABLE ${table}_new RENAME TO ${table};
  `);
  if (sequence !== undefined) {
    db.prepare("DELETE FROM main.sqlite_sequence WHERE name = ?").run(table);
    db.prepare("INSERT INTO main.sqlite_sequence (name, seq) VALUES (?, ?)").run(table, sequence);
  }
  const dropped: number = before - count();
  if (dropped) log.warn("app", `migration dropped ${dropped} rows from ${table} that referred to nothing`);
}

// Gives every table an integer id, associates tables by those ids, declares times as DATETIMETZ, and
// normalizes what was duplicated or packed into JSON.
export const integerKeys: RunnableMigration<DatabaseSync> = {
  name: "030-integer-keys",
  async up({ context: db }) {
    // PRs and chats share messages and other records. Each owns one row in `conversations`, so those
    // records have a single table to refer to. PR and chat ids stay the old rowids.
    db.exec(`
      CREATE TEMP TABLE conversation_map (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        pr_id INTEGER,
        chat_id INTEGER,
        agent_thread_id TEXT NOT NULL
      );
      INSERT INTO conversation_map (key, pr_id, agent_thread_id)
        SELECT key, rowid, agent_thread_id FROM prs ORDER BY rowid;
      INSERT INTO conversation_map (key, chat_id, agent_thread_id)
        SELECT key, rowid, agent_thread_id FROM chats ORDER BY rowid;
    `);

    rebuild(
      db,
      "codex_threads",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       conversation_id INTEGER NOT NULL REFERENCES conversations(id),
       thread_id TEXT NOT NULL,
       archived INTEGER NOT NULL DEFAULT 0,
       archive_uncertain INTEGER NOT NULL DEFAULT 0,
       in_codex INTEGER NOT NULL DEFAULT 0,
       UNIQUE (conversation_id, thread_id)`,
      "conversation_id, thread_id, archived, archive_uncertain, in_codex",
      `SELECT c.id, t.thread_id, t.archived, t.archive_uncertain, 1
       FROM codex_threads t JOIN conversation_map c ON c.key = t.conversation_key ORDER BY t.rowid`,
    );
    // Threads still referred to but no longer listed are not ones to archive or delete.
    db.exec(`
      INSERT OR IGNORE INTO codex_threads (conversation_id, thread_id)
        SELECT id, agent_thread_id FROM conversation_map WHERE agent_thread_id <> ''
        UNION ALL
        SELECT c.id, m.native_thread_id FROM messages m JOIN conversation_map c ON c.key = m.pr_key
        WHERE m.native_thread_id <> '';

      CREATE TABLE conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pr_id INTEGER UNIQUE REFERENCES prs(id),
        chat_id INTEGER UNIQUE REFERENCES chats(id),
        agent_codex_thread_id INTEGER REFERENCES codex_threads(id),
        CHECK ((pr_id IS NULL) <> (chat_id IS NULL))
      );
      INSERT INTO conversations (id, pr_id, chat_id, agent_codex_thread_id)
        SELECT c.id, c.pr_id, c.chat_id, t.id FROM conversation_map c
        LEFT JOIN codex_threads t ON t.conversation_id = c.id AND t.thread_id = c.agent_thread_id;

      -- A reviewer's label was copied onto each of its messages. A native Codex subagent is named once
      -- per thread; a configured reviewer once per conversation.
      CREATE TABLE reviewers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id),
        codex_thread_id INTEGER UNIQUE REFERENCES codex_threads(id),
        name TEXT NOT NULL
      );
      CREATE UNIQUE INDEX reviewers_conversation_id_name ON reviewers (conversation_id, name)
        WHERE codex_thread_id IS NULL;

      CREATE TEMP TABLE message_labels AS
        SELECT m.id, c.id AS conversation_id, t.id AS codex_thread_id,
          nullif(m.reviewer, '') AS reviewer, nullif(m.launch, '') AS launch
        FROM messages m JOIN conversation_map c ON c.key = m.pr_key
        LEFT JOIN codex_threads t ON t.conversation_id = c.id AND t.thread_id = m.native_thread_id;

      -- The newest label of a native thread is its current name.
      INSERT INTO reviewers (conversation_id, codex_thread_id, name)
        SELECT conversation_id, codex_thread_id, coalesce(reviewer, launch) FROM message_labels
        WHERE id IN (
          SELECT max(id) FROM message_labels
          WHERE codex_thread_id IS NOT NULL AND coalesce(reviewer, launch) IS NOT NULL
          GROUP BY codex_thread_id
        );
      INSERT INTO reviewers (conversation_id, name)
        SELECT conversation_id, reviewer FROM message_labels
        WHERE codex_thread_id IS NULL AND reviewer IS NOT NULL
        UNION
        SELECT conversation_id, launch FROM message_labels
        WHERE codex_thread_id IS NULL AND launch IS NOT NULL;
    `);

    rebuild(
      db,
      "messages",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       conversation_id INTEGER NOT NULL REFERENCES conversations(id),
       role TEXT NOT NULL,
       body TEXT NOT NULL,
       created_at DATETIMETZ NOT NULL,
       reviewer_id INTEGER REFERENCES reviewers(id),
       launched_reviewer_id INTEGER REFERENCES reviewers(id),
       template TEXT,
       reviewer_request TEXT
         CHECK (reviewer_request IN ('pending', 'queued', 'running', 'completed', 'retry')),
       reviewer_request_message_id INTEGER REFERENCES messages(id),
       reviewer_diff TEXT,
       tool_call_id TEXT,
       tool_input TEXT,
       tool_output TEXT,
       chat_pending INTEGER NOT NULL DEFAULT 0,
       review_head TEXT,
       review_status TEXT,
       unseen_permission_timeout INTEGER NOT NULL DEFAULT 0,
       issue_id INTEGER REFERENCES issues(id),
       issue_event TEXT`,
      `id, conversation_id, role, body, created_at, reviewer_id, launched_reviewer_id, template,
       reviewer_request, reviewer_request_message_id, reviewer_diff, tool_call_id, tool_input, tool_output,
       chat_pending, review_head, review_status, unseen_permission_timeout, issue_id, issue_event`,
      // A native launch card is worded from the reviewer's current name, so it keeps no body.
      `SELECT m.id, l.conversation_id, m.role,
         CASE WHEN l.codex_thread_id IS NOT NULL AND l.launch IS NOT NULL THEN '' ELSE m.body END,
         m.created_at,
         (SELECT r.id FROM reviewers r WHERE l.reviewer IS NOT NULL AND CASE
            WHEN l.codex_thread_id IS NOT NULL THEN r.codex_thread_id = l.codex_thread_id
            ELSE r.codex_thread_id IS NULL AND r.conversation_id = l.conversation_id AND r.name = l.reviewer
          END),
         (SELECT r.id FROM reviewers r WHERE l.launch IS NOT NULL AND CASE
            WHEN l.codex_thread_id IS NOT NULL THEN r.codex_thread_id = l.codex_thread_id
            ELSE r.codex_thread_id IS NULL AND r.conversation_id = l.conversation_id AND r.name = l.launch
          END),
         m.template, m.reviewer_request,
         (SELECT q.id FROM messages q WHERE q.id = m.reviewer_request_id), m.reviewer_diff, m.tool_call_id,
         m.tool_input, m.tool_output, m.chat_pending, m.review_head, m.review_status,
         m.unseen_permission_timeout, i.id, CASE WHEN i.id IS NOT NULL THEN m.issue_event END
       FROM messages m JOIN message_labels l ON l.id = m.id LEFT JOIN issues i ON i.id = m.issue_id
       ORDER BY m.id`,
    );
    db.exec("DROP TABLE message_labels");

    const prColumns = `repo, number, title, url, author, state, section, position, head_sha, last_reviewed_sha,
      head_author, ci_status, ci_detail, last_ci_result, threads_total, threads_unresolved, comment_count,
      summary, triage_tag, added_at, updated_at, tracked, reviewer_selection_retry_sha, deferred_follow_up,
      reviewer_selection_retry_patch, turns_paused, first_look_pending, last_patch_incomplete, done_at`;
    rebuild(
      db,
      "prs",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       repo TEXT NOT NULL CHECK (repo NOT GLOB '*:*'),
       number INTEGER NOT NULL,
       key TEXT NOT NULL GENERATED ALWAYS AS (repo || '#' || number) VIRTUAL UNIQUE,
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
       added_at DATETIMETZ NOT NULL,
       updated_at DATETIMETZ NOT NULL,
       tracked INTEGER NOT NULL DEFAULT 1,
       reviewer_selection_retry_sha TEXT NOT NULL DEFAULT '',
       deferred_follow_up TEXT,
       reviewer_selection_retry_patch TEXT NOT NULL DEFAULT '',
       reviewer_selection_retry_message_id INTEGER REFERENCES messages(id),
       turns_paused INTEGER NOT NULL DEFAULT 0,
       review_update_message_id INTEGER REFERENCES messages(id),
       first_look_pending INTEGER NOT NULL DEFAULT 0,
       last_patch_incomplete INTEGER NOT NULL DEFAULT 0,
       done_at DATETIMETZ`,
      `id, ${prColumns}, reviewer_selection_retry_message_id, review_update_message_id`,
      `SELECT p.rowid, ${prColumns},
         (SELECT id FROM messages WHERE id = p.reviewer_selection_retry_request_id),
         (SELECT id FROM messages WHERE id = p.review_update_message_id)
       FROM prs p ORDER BY p.rowid`,
    );

    // `done_at` already says whether a chat is done.
    rebuild(
      db,
      "chats",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       key TEXT NOT NULL UNIQUE CHECK (key GLOB 'chat:*'),
       turns_paused INTEGER NOT NULL DEFAULT 0,
       title TEXT,
       done_at DATETIMETZ`,
      "id, key, turns_paused, title, done_at",
      "SELECT rowid, key, turns_paused, title, done_at FROM chats ORDER BY rowid",
    );

    // An issue was one JSON document.
    rebuild(
      db,
      "issues",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       pr_id INTEGER NOT NULL REFERENCES prs(id),
       source TEXT NOT NULL,
       body TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
       resolution TEXT,
       file TEXT,
       line INTEGER,
       end_line INTEGER,
       priority TEXT,
       code TEXT,
       location_head_sha TEXT`,
      "id, pr_id, source, body, status, resolution, file, line, end_line, priority, code, location_head_sha",
      `SELECT i.id, c.pr_id, i.source, coalesce(i.data ->> '$.body', ''),
         CASE i.data ->> '$.status' WHEN 'resolved' THEN 'resolved' ELSE 'open' END,
         i.data ->> '$.resolution', i.data ->> '$.file', i.data ->> '$.line', i.data ->> '$.endLine',
         i.data ->> '$.priority', i.data ->> '$.code', i.data ->> '$.locationHeadSha'
       FROM issues i JOIN conversation_map c ON c.key = i.pr_key ORDER BY i.id`,
    );

    // The issue determines the PR.
    rebuild(
      db,
      "issue_responses",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       issue_id INTEGER NOT NULL REFERENCES issues(id),
       message TEXT NOT NULL,
       head_sha TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending',
       reply TEXT NOT NULL DEFAULT ''`,
      "id, issue_id, message, head_sha, status, reply",
      `SELECT r.id, i.id, r.message, r.head_sha, r.status, r.reply
       FROM issue_responses r JOIN issues i ON i.id = r.issue_id ORDER BY r.id`,
    );

    rebuild(
      db,
      "pending_chat_reviews",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       pr_id INTEGER NOT NULL UNIQUE REFERENCES prs(id),
       message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id),
       head_sha TEXT NOT NULL,
       context TEXT NOT NULL,
       automatic_plan TEXT`,
      "pr_id, message_id, head_sha, context, automatic_plan",
      `SELECT c.pr_id, m.id, r.head_sha, r.context, r.automatic_plan
       FROM pending_chat_reviews r JOIN conversation_map c ON c.key = r.pr_key
       JOIN messages m ON m.id = r.request_id ORDER BY r.rowid`,
    );

    rebuild(
      db,
      "patch_files",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       pr_id INTEGER NOT NULL REFERENCES prs(id) ON DELETE CASCADE,
       path TEXT NOT NULL,
       UNIQUE (pr_id, path)`,
      "pr_id, path",
      `SELECT c.pr_id, f.path FROM patch_files f JOIN conversation_map c ON c.key = f.pr_key
       WHERE c.pr_id IS NOT NULL ORDER BY f.rowid`,
    );

    rebuild(
      db,
      "pr_tags",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       pr_id INTEGER NOT NULL REFERENCES prs(id),
       tag TEXT NOT NULL,
       created_at DATETIMETZ NOT NULL,
       UNIQUE (pr_id, tag)`,
      "pr_id, tag, created_at",
      `SELECT c.pr_id, t.tag, t.created_at FROM pr_tags t JOIN conversation_map c ON c.key = t.pr_key
       WHERE c.pr_id IS NOT NULL ORDER BY t.rowid`,
    );

    // A proposal need not come from a conversation.
    rebuild(
      db,
      "proposals",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       conversation_id INTEGER REFERENCES conversations(id),
       config_key TEXT NOT NULL,
       value_json TEXT NOT NULL,
       reason TEXT NOT NULL DEFAULT '',
       status TEXT NOT NULL DEFAULT 'pending',
       created_at DATETIMETZ NOT NULL`,
      "id, conversation_id, config_key, value_json, reason, status, created_at",
      `SELECT o.id, c.id, o.config_key, o.value_json, o.reason, o.status, o.created_at
       FROM proposals o LEFT JOIN conversation_map c ON c.key = o.pr_key ORDER BY o.id`,
    );

    rebuild(
      db,
      "codex_archive_pending",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id)`,
      "conversation_id",
      `SELECT c.id FROM codex_archive_pending a JOIN conversation_map c ON c.key = a.conversation_key
       ORDER BY a.rowid`,
    );

    // Outlives the conversations it came from, so it refers to no other table.
    rebuild(
      db,
      "codex_delete_pending",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       thread_id TEXT NOT NULL UNIQUE`,
      "thread_id",
      "SELECT thread_id FROM codex_delete_pending ORDER BY rowid",
    );

    rebuild(
      db,
      "motd_tips",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       tip TEXT NOT NULL UNIQUE,
       added_at DATETIMETZ NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       last_seen DATETIMETZ,
       is_hidden INTEGER NOT NULL DEFAULT 0`,
      "tip, added_at, last_seen, is_hidden",
      // CURRENT_TIMESTAMP, the old default, is UTC but does not say so.
      "SELECT tip, strftime('%Y-%m-%dT%H:%M:%fZ', added_at), last_seen, is_hidden FROM motd_tips ORDER BY rowid",
    );

    rebuild(
      db,
      "conversation_tips",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id),
       motd_tip_id INTEGER NOT NULL REFERENCES motd_tips(id),
       shown_on DATETIMETZ NOT NULL,
       dismissed INTEGER NOT NULL DEFAULT 0`,
      "conversation_id, motd_tip_id, shown_on, dismissed",
      `SELECT c.id, m.id, t.shown_on, t.dismissed
       FROM conversation_tips t JOIN conversation_map c ON c.key = t.conversation
       JOIN motd_tips m ON m.tip = t.tip ORDER BY t.rowid`,
    );

    rebuild(
      db,
      "schema_migrations",
      `id INTEGER PRIMARY KEY AUTOINCREMENT,
       name TEXT NOT NULL UNIQUE`,
      "id, name",
      "SELECT rowid, name FROM schema_migrations ORDER BY rowid",
    );

    db.exec(`
      DROP TABLE conversation_map;
      CREATE INDEX messages_conversation_id ON messages (conversation_id, id);
      CREATE UNIQUE INDEX messages_tool_call ON messages (conversation_id, tool_call_id)
        WHERE tool_call_id IS NOT NULL;
      CREATE INDEX messages_chat_pending ON messages (conversation_id, id) WHERE chat_pending = 1;
      CREATE INDEX messages_unseen_permission_timeout ON messages (conversation_id, id)
        WHERE unseen_permission_timeout = 1;
      CREATE INDEX issues_pr_id ON issues (pr_id);
      CREATE INDEX issue_responses_issue_id ON issue_responses (issue_id);
      -- The key that the app and its MCP server use for each conversation.
      CREATE VIEW conversation_keys (conversation_id, key) AS
        SELECT c.id, prs.key FROM conversations c JOIN prs ON prs.id = c.pr_id
        UNION ALL
        SELECT c.id, chats.key FROM conversations c JOIN chats ON chats.id = c.chat_id;
      -- Messages with their reviewer names and native thread, for reading.
      CREATE VIEW message_entries AS
        SELECT m.id, m.conversation_id, m.role,
          CASE WHEN l.codex_thread_id IS NOT NULL THEN 'Launching ' || l.name || '...' ELSE m.body END AS body,
          m.created_at, r.name AS reviewer, l.name AS launch, t.thread_id AS native_thread_id,
          m.reviewer_id, m.template, m.reviewer_request, m.reviewer_request_message_id, m.reviewer_diff,
          m.tool_call_id, m.tool_input, m.tool_output, m.chat_pending, m.review_head, m.review_status,
          m.unseen_permission_timeout, m.issue_id, m.issue_event
        FROM messages m
        LEFT JOIN reviewers r ON r.id = m.reviewer_id
        LEFT JOIN reviewers l ON l.id = m.launched_reviewer_id
        LEFT JOIN codex_threads t ON t.id = coalesce(r.codex_thread_id, l.codex_thread_id);
    `);
  },
};
