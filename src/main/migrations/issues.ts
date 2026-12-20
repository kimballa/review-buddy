import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const issues: RunnableMigration<DatabaseSync> = {
  name: "006-issues",
  async up({ context: db }) {
    // Dynamic tools are registered at thread creation. The next turn reloads the whole PR and saved feedback.
    db.exec(`
      CREATE TABLE issues (
        id INTEGER PRIMARY KEY,
        pr_key TEXT NOT NULL REFERENCES prs(key),
        source TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX issues_pr_key ON issues(pr_key);
      UPDATE prs SET agent_thread_id = '';
    `);
  },
};
