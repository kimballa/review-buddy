import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

// The tip that the agent platform can be changed, shown when both CLIs are installed.
export const platformTip: RunnableMigration<DatabaseSync> = {
  name: "033-platform-tip",
  async up({ context: db }) {
    db.exec("INSERT INTO motd_tips (tip) VALUES ('platform')");
  },
};
