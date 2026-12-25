import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const specialistRecovery: RunnableMigration<DatabaseSync> = {
  name: "011-specialist-recovery",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE pending_chat_reviews ADD COLUMN automatic_plan TEXT;
      ALTER TABLE prs ADD COLUMN deferred_follow_up TEXT;
    `);
  },
};
