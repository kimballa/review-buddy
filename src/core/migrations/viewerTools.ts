import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const viewerTools: RunnableMigration<DatabaseSync> = {
  name: "034-viewer-tools",
  async up({ context: db }) {
    db.exec(`
      -- Codex fixes the tool list at thread creation. Fresh PR threads can open diffs and files.
      UPDATE agent_threads SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE superseded_at IS NULL
          AND id IN (SELECT agent_thread_id FROM conversations WHERE pr_id IS NOT NULL);
      UPDATE conversations SET agent_thread_id = NULL WHERE pr_id IS NOT NULL;

      -- The comparison a message's line numbers refer to, and the PR's current one.
      ALTER TABLE messages ADD COLUMN review_base TEXT;
      ALTER TABLE prs ADD COLUMN base_sha TEXT NOT NULL DEFAULT '';
      DROP VIEW message_entries;
      CREATE VIEW message_entries AS
        SELECT m.id, m.conversation_id, m.role,
          CASE WHEN l.agent_thread_id IS NOT NULL THEN 'Launching ' || l.name || '...' ELSE m.body END AS body,
          m.created_at, r.name AS reviewer, l.name AS launch, t.thread_id AS native_thread_id,
          m.reviewer_id, m.template, m.reviewer_request, m.reviewer_request_message_id, m.reviewer_diff,
          m.tool_call_id, m.tool_input, m.tool_output, m.chat_pending, m.review_head, m.review_base,
          m.review_status, m.unseen_permission_timeout, m.issue_id, m.issue_event
        FROM messages m
        LEFT JOIN reviewers r ON r.id = m.reviewer_id
        LEFT JOIN reviewers l ON l.id = m.launched_reviewer_id
        LEFT JOIN agent_threads t ON t.id = coalesce(r.agent_thread_id, l.agent_thread_id);
    `);
  },
};
