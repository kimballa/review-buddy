import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const toolCalls: RunnableMigration<DatabaseSync> = {
  name: "013-tool-calls",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN tool_call_id TEXT;
      ALTER TABLE messages ADD COLUMN tool_input TEXT;
      ALTER TABLE messages ADD COLUMN tool_output TEXT;
      CREATE UNIQUE INDEX messages_tool_call ON messages(pr_key, tool_call_id) WHERE tool_call_id IS NOT NULL;
    `);
  },
};
