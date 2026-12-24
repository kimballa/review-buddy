import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const chatRetention: RunnableMigration<DatabaseSync> = {
  name: "029-chat-retention",
  async up({ context: db }) {
    // As for PRs, chats archived before now start their retention period at the upgrade.
    db.exec(`
      ALTER TABLE chats ADD COLUMN done_at DATETIMETZ;
      UPDATE chats SET done_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE done = 1;
      -- Threads of deleted conversations, kept until Codex confirms they are gone.
      CREATE TABLE codex_delete_pending (thread_id TEXT PRIMARY KEY);
    `);
  },
};
