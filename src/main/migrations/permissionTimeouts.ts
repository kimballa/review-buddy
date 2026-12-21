import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

export const permissionTimeouts: RunnableMigration<DatabaseSync> = {
  name: "023-permission-timeouts",
  async up({ context: db }) {
    db.exec(`
      ALTER TABLE messages ADD COLUMN unseen_permission_timeout INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX messages_unseen_permission_timeout ON messages (pr_key, id)
        WHERE unseen_permission_timeout = 1;
    `);
  },
};
