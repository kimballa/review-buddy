import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewerSelectionAttempt: RunnableMigration<DatabaseSync> = {
  name: "012-reviewer-selection-attempt",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE prs ADD COLUMN reviewer_selection_retry_patch TEXT NOT NULL DEFAULT '';
      ALTER TABLE prs ADD COLUMN reviewer_selection_retry_request_id INTEGER REFERENCES messages(id);
    `);
  },
};
