import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const turnPause: RunnableMigration<DatabaseSync> = {
  name: "014-turn-pause",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE prs ADD COLUMN turns_paused INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE messages ADD COLUMN chat_pending INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX messages_chat_pending ON messages(pr_key, id) WHERE chat_pending = 1;
    `);
  },
};
