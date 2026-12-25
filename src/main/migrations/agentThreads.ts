import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

// Threads can belong to any agent platform. Until now they were all Codex's, except those of the fake
// agent, which names its threads itself.
export const agentThreads: RunnableMigration<DatabaseSync> = {
  name: "031-agent-threads",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE codex_threads RENAME TO agent_threads;
      ALTER TABLE agent_threads RENAME COLUMN in_codex TO on_platform;
      ALTER TABLE agent_threads ADD COLUMN platform TEXT NOT NULL DEFAULT 'codex';
      UPDATE agent_threads SET platform = 'fake' WHERE thread_id LIKE 'fake-%';
      ALTER TABLE conversations RENAME COLUMN agent_codex_thread_id TO agent_thread_id;
      ALTER TABLE reviewers RENAME COLUMN codex_thread_id TO agent_thread_id;

      ALTER TABLE codex_archive_pending RENAME TO agent_archive_pending;
      ALTER TABLE codex_delete_pending RENAME TO agent_delete_pending;
      ALTER TABLE agent_delete_pending ADD COLUMN platform TEXT NOT NULL DEFAULT 'codex';
    `);
  },
};
