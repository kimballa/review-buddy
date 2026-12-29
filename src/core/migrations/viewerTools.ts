import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const viewerTools: RunnableMigration<DatabaseSync> = {
  name: "034-viewer-tools",
  async up({ context: db }) {
    // Codex fixes the tool list at thread creation. Fresh PR threads can open diffs and files.
    db.exec("UPDATE conversations SET agent_thread_id = NULL WHERE pr_id IS NOT NULL");
  },
};
