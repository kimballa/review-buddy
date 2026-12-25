import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewerDetails: RunnableMigration<DatabaseSync> = {
  name: "005-reviewer-details",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN reviewer_diff TEXT;
      ALTER TABLE messages ADD COLUMN native_thread_id TEXT;
    `);
  },
};
