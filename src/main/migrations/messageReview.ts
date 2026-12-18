import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const messageReview: RunnableMigration<DatabaseSync> = {
  name: "002-message-review",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN reviewer TEXT;
      ALTER TABLE messages ADD COLUMN launch TEXT;
      ALTER TABLE messages ADD COLUMN template TEXT;
    `);

    // Early builds of the reviewer feature stored these values separately.
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='message_context'").get()) {
      db.exec(`
        UPDATE messages SET reviewer = c.reviewer, launch = c.launch, template = c.template
        FROM message_context AS c WHERE messages.id = c.message_id;
        DROP TABLE message_context;
      `);
    }
  },
};
