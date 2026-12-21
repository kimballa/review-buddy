import type { DatabaseSync } from "node:sqlite";
import { Umzug } from "umzug";
import { chatDone } from "./chatDone";
import { chatReviews } from "./chatReviews";
import { chatTitles } from "./chatTitles";
import { codexArchiveUncertainty } from "./codexArchiveUncertainty";
import { codexThreads } from "./codexThreads";
import { configProposalTool } from "./configProposalTool";
import { conversations } from "./conversations";
import { firstLookPending } from "./firstLookPending";
import { initial } from "./initial";
import { issues } from "./issues";
import { messageReview } from "./messageReview";
import { patchFiles } from "./patchFiles";
import { permissionTimeouts } from "./permissionTimeouts";
import { reviewUpdate } from "./reviewUpdate";
import { reviewerDetails } from "./reviewerDetails";
import { reviewerRequestProgress } from "./reviewerRequestProgress";
import { reviewerRuns } from "./reviewerRuns";
import { reviewerRequests } from "./reviewerRequests";
import { reviewerSelectionAttempt } from "./reviewerSelectionAttempt";
import { reviewerSelectionRetry } from "./reviewerSelectionRetry";
import { specialistRecovery } from "./specialistRecovery";
import { toolCalls } from "./toolCalls";
import { tracking } from "./tracking";
import { turnPause } from "./turnPause";

// Explicit imports keep migrations in the Electron main bundle.
const migrations = [
  initial,
  messageReview,
  reviewerRequests,
  reviewerRequestProgress,
  reviewerDetails,
  issues,
  tracking,
  chatReviews,
  configProposalTool,
  reviewerSelectionRetry,
  specialistRecovery,
  reviewerSelectionAttempt,
  toolCalls,
  turnPause,
  reviewUpdate,
  conversations,
  reviewerRuns,
  chatTitles,
  chatDone,
  codexThreads,
  codexArchiveUncertainty,
  firstLookPending,
  patchFiles,
  permissionTimeouts,
];

/** Hold the SQLite write lock from reading the ledger through committing all pending changes. */
export async function migrate(db: DatabaseSync): Promise<void> {
  const runner = new Umzug<DatabaseSync>({
    migrations,
    context: db,
    logger: undefined,
    storage: {
      async executed() {
        const names = db
          .prepare("SELECT name FROM schema_migrations ORDER BY rowid")
          .all()
          .map((row) => String(row.name));
        if (names.some((name, index) => migrations[index]?.name !== name)) {
          throw new Error(
            "This database has a migration history this version of ReviewBuddy does not support.",
          );
        }
        return names;
      },
      async logMigration({ name }) {
        db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(name);
      },
      async unlogMigration() {
        throw new Error("ReviewBuddy migrations are forward-only.");
      },
    },
  });
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
    await runner.up();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
