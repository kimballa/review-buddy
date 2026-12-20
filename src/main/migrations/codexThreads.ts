import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const codexThreads: RunnableMigration<DatabaseSync> = {
  name: "019-codex-threads",
  async up({ context: db }) {
    db.exec(`
      CREATE TABLE codex_threads (
        conversation_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_key, thread_id)
      );
      CREATE TABLE codex_archive_pending (conversation_key TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO codex_threads (conversation_key, thread_id)
        SELECT key, agent_thread_id FROM prs WHERE agent_thread_id <> ''
        UNION ALL SELECT key, agent_thread_id FROM chats WHERE agent_thread_id <> ''
        UNION ALL SELECT pr_key, native_thread_id FROM messages WHERE native_thread_id <> '';
    `);
  },
};
