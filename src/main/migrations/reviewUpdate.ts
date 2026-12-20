import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const reviewUpdate: RunnableMigration<DatabaseSync> = {
  name: "015-review-update",
  async up({ context: db }) {
    db.exec("ALTER TABLE prs ADD COLUMN review_update_message_id INTEGER REFERENCES messages(id)");
  },
};
