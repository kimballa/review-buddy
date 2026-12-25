import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const configProposalTool: RunnableMigration<DatabaseSync> = {
  name: "009-config-proposal-tool",
  async up({ context: db }) {
    // Codex fixes the tool list at thread creation. Rehydrate from saved history on the next turn.
    db.exec("UPDATE prs SET agent_thread_id = '' WHERE agent_thread_id <> ''");
  },
};
