import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewerRequestProgress: RunnableMigration<DatabaseSync> = {
  name: "004-reviewer-request-progress",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages RENAME COLUMN reviewer_request TO legacy_reviewer_request;
      ALTER TABLE messages ADD COLUMN reviewer_request TEXT
        CHECK (reviewer_request IN ('pending', 'queued', 'running', 'completed', 'retry'));
      ALTER TABLE messages ADD COLUMN reviewer_request_id INTEGER REFERENCES messages(id);
      UPDATE messages
        SET reviewer_request = CASE legacy_reviewer_request
          WHEN 'started' THEN 'retry'
          ELSE legacy_reviewer_request
        END
        WHERE legacy_reviewer_request IS NOT NULL;
      ALTER TABLE messages DROP COLUMN legacy_reviewer_request;
    `);
  },
};
