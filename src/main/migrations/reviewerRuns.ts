import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewerRuns: RunnableMigration<DatabaseSync> = {
  name: "016-reviewer-runs",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN review_head TEXT;
      ALTER TABLE messages ADD COLUMN review_status TEXT;
      -- Automatic and chat reviews saved a SHA-1. Other requests saved a patch digest.
      UPDATE messages SET review_head=reviewer_diff
        WHERE reviewer IS NOT NULL AND length(reviewer_diff)=40 AND reviewer_diff NOT GLOB '*[^0-9a-f]*';
   `);
  },
};
