import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const memoryTool: RunnableMigration<DatabaseSync> = {
  name: "025-memory-tool",
  async up({ context: db }) {
    // Dynamic tools are fixed at thread creation. Fresh threads can propose memories.
    db.exec(`
      UPDATE prs SET agent_thread_id = '' WHERE agent_thread_id <> '';
      UPDATE chats SET agent_thread_id = '' WHERE agent_thread_id <> '';
    `);
  },
};
