import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const tracking: RunnableMigration<DatabaseSync> = {
  name: "007-tracking",
  async up({ context: db }) {
    db.exec("ALTER TABLE prs ADD COLUMN tracked INTEGER NOT NULL DEFAULT 1");
  },
};
