import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const doneAt: RunnableMigration<DatabaseSync> = {
  name: "028-done-at",
  async up({ context: db }) {
    // When existing PRs finished is unknown, so their retention period starts at the upgrade.
    db.exec(`
      ALTER TABLE prs ADD COLUMN done_at DATETIMETZ;
      UPDATE prs SET done_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE tracked = 0 OR section = 'done';
    `);
  },
};
