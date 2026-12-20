import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewerSelectionRetry: RunnableMigration<DatabaseSync> = {
  name: "010-reviewer-selection-retry",
  async up({ context: db }) {
    db.exec("ALTER TABLE prs ADD COLUMN reviewer_selection_retry_sha TEXT NOT NULL DEFAULT ''");
  },
};
