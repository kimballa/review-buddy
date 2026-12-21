import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const patchFiles: RunnableMigration<DatabaseSync> = {
  name: "023-patch-files",
  async up({ context: db }) {
    db.exec(`
      CREATE TABLE patch_files (
        pr_key TEXT NOT NULL REFERENCES prs(key) ON DELETE CASCADE,
        path TEXT NOT NULL,
        PRIMARY KEY (pr_key, path)
      );
      ALTER TABLE prs ADD COLUMN last_patch_incomplete INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
