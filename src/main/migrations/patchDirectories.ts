import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const patchDirectories: RunnableMigration<DatabaseSync> = {
  name: "023-patch-directories",
  async up({ context: db }) {
    db.exec(`
      CREATE TABLE patch_directories (
        pr_key TEXT NOT NULL REFERENCES prs(key) ON DELETE CASCADE,
        directory TEXT NOT NULL,
        PRIMARY KEY (pr_key, directory)
      );
      ALTER TABLE prs ADD COLUMN last_patch_incomplete INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
