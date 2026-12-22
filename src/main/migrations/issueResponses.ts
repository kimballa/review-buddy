import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const issueResponses: RunnableMigration<DatabaseSync> = {
  name: "026-issue-responses",
  async up({ context: db }) {
    db.exec(`
      CREATE TABLE issue_responses (
        id INTEGER PRIMARY KEY,
        pr_key TEXT NOT NULL REFERENCES prs(key),
        issue_id INTEGER NOT NULL,
        message TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        reply TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX issue_responses_pr_key ON issue_responses(pr_key);
    `);
  },
};
