import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const conversations: RunnableMigration<DatabaseSync> = {
  name: "015-conversations",
  async up({ context: db }) {
    db.exec(`
      CREATE TABLE chats (
        key TEXT PRIMARY KEY,
        agent_thread_id TEXT NOT NULL DEFAULT '',
        turns_paused INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE motd_tips (
        tip TEXT PRIMARY KEY,
        added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_seen TEXT,
        is_hidden INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO motd_tips(tip) VALUES ('mcp'),('checkout'),('reviewers');
      CREATE TABLE conversation_tips (
        conversation TEXT PRIMARY KEY,
        shown_on TEXT NOT NULL,
        tip TEXT NOT NULL REFERENCES motd_tips(tip),
        dismissed INTEGER NOT NULL DEFAULT 0
      );
      -- Dynamic tool schemas are fixed when a Codex thread starts.
      UPDATE prs SET agent_thread_id='' WHERE agent_thread_id<>'';
    `);
  },
};
