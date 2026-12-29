import type { DatabaseSync } from "node:sqlite";
import { supersededThreads } from "./supersededThreads";
import { Umzug } from "umzug";
import { agentThreads } from "./agentThreads";
import { chatDone } from "./chatDone";
import { chatRetention } from "./chatRetention";
import { chatReviews } from "./chatReviews";
import { chatTitles } from "./chatTitles";
import { codexArchiveUncertainty } from "./codexArchiveUncertainty";
import { codexThreads } from "./codexThreads";
import { configProposalTool } from "./configProposalTool";
import { conversations } from "./conversations";
import { doneAt } from "./doneAt";
import { firstLookPending } from "./firstLookPending";
import { initial } from "./initial";
import { integerKeys } from "./integerKeys";
import { issueEvents } from "./issueEvents";
import { issueResponses } from "./issueResponses";
import { issues } from "./issues";
import { memoryTool } from "./memoryTool";
import { messageReview } from "./messageReview";
import { patchFiles } from "./patchFiles";
import { permissionTimeouts } from "./permissionTimeouts";
import { platformTip } from "./platformTip";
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
import { viewerTools } from "./viewerTools";

// Explicit imports keep migrations in the Electron main bundle.
export const migrations = [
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
  memoryTool,
  issueResponses,
  issueEvents,
  doneAt,
  chatRetention,
  integerKeys,
  agentThreads,
  supersededThreads,
  platformTip,
  viewerTools,
];

function appliedMigrationNames(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM schema_migrations ORDER BY rowid")
    .all()
    .map((row) => String(row.name));
}

/** Hold the SQLite write lock from reading the ledger through committing all pending changes. */
export async function migrate(db: DatabaseSync): Promise<void> {
  const runner = new Umzug<DatabaseSync>({
    migrations,
    context: db,
    logger: undefined,
    storage: {
      async executed() {
        const names = appliedMigrationNames(db);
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
  // Rebuilding a table needs foreign keys off, which SQLite ignores inside a transaction. They are
  // checked below, before anything commits.
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)",
    );
    const names = appliedMigrationNames(db);
    const previousTimeoutName = "023-permission-timeouts";
    // Builds before the base merge applied the timeout schema before the patch-files migration existed.
    if (
      names.length === migrations.indexOf(patchFiles) + 1 &&
      names.at(-1) === previousTimeoutName &&
      names.slice(0, -1).every((name, index) => migrations[index]?.name === name)
    ) {
      db.prepare("DELETE FROM schema_migrations WHERE name = ?").run(previousTimeoutName);
      await runner.up({ to: patchFiles.name });
      db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(permissionTimeouts.name);
    }
    const applied = await runner.up();
    if (applied.length && db.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("A database migration left a broken foreign key.");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
