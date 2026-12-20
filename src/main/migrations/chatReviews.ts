import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const chatReviews: RunnableMigration<DatabaseSync> = {
  name: "008-chat-reviews",
  async up({ context: db }) {
    // Only the snapshot needed to recover an unfinished chat is retained.
    db.exec(`CREATE TABLE pending_chat_reviews (
      pr_key TEXT PRIMARY KEY REFERENCES prs(key),
      request_id INTEGER NOT NULL REFERENCES messages(id),
      head_sha TEXT NOT NULL,
      context TEXT NOT NULL
    )`);
  },
};
