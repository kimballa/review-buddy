import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

// A thread is superseded once its conversation has moved to another platform or been reset. Resetting
// also leaves everything up to a message out of what agents are sent.
export const supersededThreads: RunnableMigration<DatabaseSync> = {
  name: "032-superseded-threads",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE agent_threads ADD COLUMN superseded_at DATETIMETZ;
      ALTER TABLE conversations ADD COLUMN history_after_message_id INTEGER REFERENCES messages(id);
    `);
  },
};
