import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const firstLookPending: RunnableMigration<DatabaseSync> = {
  name: "022-first-look-pending",
  async up({ context: db }) {
    db.exec("ALTER TABLE prs ADD COLUMN first_look_pending INTEGER NOT NULL DEFAULT 0");
  },
};
