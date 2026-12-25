import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewerRequests: RunnableMigration<DatabaseSync> = {
  name: "003-reviewer-requests",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN reviewer_request TEXT
        CHECK (reviewer_request IN ('pending', 'queued', 'started'));
    `);
  },
};
