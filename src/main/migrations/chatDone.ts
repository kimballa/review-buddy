import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const chatDone: RunnableMigration<DatabaseSync> = {
  name: "018-chat-done",
  async up({ context: db }) {
    db.exec("ALTER TABLE chats ADD COLUMN done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))");
  },
};
