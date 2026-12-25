import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const chatTitles: RunnableMigration<DatabaseSync> = {
  name: "018-chat-titles",
  async up({ context: db }) {
    db.exec("ALTER TABLE chats ADD COLUMN title TEXT");
  },
};
