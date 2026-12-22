import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const issueEvents: RunnableMigration<DatabaseSync> = {
  name: "027-issue-events",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN issue_id INTEGER;
      ALTER TABLE messages ADD COLUMN issue_event TEXT;
    `);
  },
};
