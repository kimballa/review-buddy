import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const codexArchiveUncertainty: RunnableMigration<DatabaseSync> = {
  name: "021-codex-archive-uncertainty",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE codex_threads ADD COLUMN archive_uncertain INTEGER NOT NULL DEFAULT 0;
      UPDATE codex_threads SET archive_uncertain = 1
        WHERE conversation_key IN (SELECT conversation_key FROM codex_archive_pending);
    `);
  },
};
