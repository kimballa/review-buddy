// Store persistence: drag-and-drop moves renumber positions contiguously and survive reopening the
// database file; conversation messages keep insertion order; user tags are trimmed, length-limited,
// case-insensitively unique (including against the agent's tag), ordered, and removable.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { initial } from "../src/main/migrations/initial";
import { messageReview } from "../src/main/migrations/messageReview";
import { reviewerRequests } from "../src/main/migrations/reviewerRequests";
import { Store } from "../src/main/store";

const dirs: string[] = [];

function tempDb(): string {
  const dir: string = mkdtempSync(join(tmpdir(), "rb-store-"));
  dirs.push(dir);
  return join(dir, "state.sqlite");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function add(store: Store, number: number): string {
  return store.insertPr({
    repo: "o/r",
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    author: "a",
    state: "open",
  }).key;
}

describe("SQLite migrations", () => {
  function legacyDb(file: string): DatabaseSync {
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, pr_key TEXT NOT NULL,
        role TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO messages VALUES (1,'o/r#1','agent','original','2026-12-18');
    `);
    return db;
  }

  it.each([false, true])("upgrades an unversioned database once (side table: %s)", async (sideTable) => {
    const file = tempDb();
    const db = legacyDb(file);
    if (sideTable)
      db.exec(`
      CREATE TABLE message_context (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        reviewer TEXT NOT NULL, launch TEXT NOT NULL, template TEXT NOT NULL
      );
      INSERT INTO message_context VALUES(1,'Security','','[PATCH]');
    `);
    db.close();

    const store = await Store.open(file);
    expect(store.listMessages("o/r#1")[0]).toMatchObject({
      id: 1,
      body: "original",
      reviewer: sideTable ? "Security" : undefined,
      template: sideTable ? "[PATCH]" : undefined,
    });
    store.addMessage("o/r#1", "activity", "Launching Docs...", { launch: "Docs" });
    store.close();
    const reopened = await Store.open(file);
    expect(reopened.listMessages("o/r#1")[1]).toMatchObject({ id: 2, launch: "Docs" });
    reopened.close();

    const check = new DatabaseSync(file);
    expect(
      check
        .prepare("SELECT name FROM schema_migrations ORDER BY rowid")
        .all()
        .map((row) => row.name),
    ).toEqual([
      "001-initial",
      "002-message-review",
      "003-reviewer-requests",
      "004-reviewer-request-progress",
      "005-reviewer-details",
      "006-issues",
      "007-tracking",
      "008-chat-reviews",
      "009-config-proposal-tool",
      "010-reviewer-selection-retry",
      "011-specialist-recovery",
      "012-reviewer-selection-attempt",
      "013-tool-calls",
    ]);
    expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name='message_context'").get()).toBeUndefined();
    check.close();
  });

  it("makes older started requests retryable without auto-queuing them", async () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY)");
    for (const migration of [initial, messageReview, reviewerRequests]) {
      await migration.up({ name: migration.name, context: db });
      db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(migration.name);
    }
    db.prepare(
      "INSERT INTO messages (pr_key, role, body, created_at, reviewer_request) VALUES (?, 'agent', '', '', 'started')",
    ).run("o/r#1");
    db.close();

    const store = await Store.open(file);
    expect(store.listMessages("o/r#1")[0].reviewerRequest).toBe("retry");
    expect(store.unfinishedReviewerRequests()).toEqual([]);
    store.close();
  });

  it("rolls back schema and ledger together when a migration fails", async () => {
    const file = tempDb();
    const db = legacyDb(file);
    db.exec("CREATE TABLE message_context (message_id INTEGER PRIMARY KEY)");
    db.close();
    await expect(Store.open(file)).rejects.toThrow("002-message-review");
    const check = new DatabaseSync(file);
    expect(
      check.prepare("SELECT name FROM pragma_table_info('messages') WHERE name='reviewer'").get(),
    ).toBeUndefined();
    expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name='schema_migrations'").get()).toBeUndefined();
    expect(check.prepare("SELECT body FROM messages").get()?.body).toBe("original");
    check.close();
  });
});

describe("Store ordering", () => {
  it("persists reorders across sections after reopening", async () => {
    const file: string = tempDb();
    const store: Store = await Store.open(file);
    const [a, b, c] = [add(store, 1), add(store, 2), add(store, 3)];
    store.movePr(c, "untriaged", 0);
    store.movePr(a, "needsReview", 0);
    store.movePr(b, "needsReview", 0);
    store.close();

    const reopened: Store = await Store.open(file);
    const order = reopened.readOrder();
    expect(order.untriaged).toEqual([c]);
    expect(order.needsReview).toEqual([b, a]);
    expect(reopened.listPrs().map((pr) => [pr.key, pr.section, pr.position])).toEqual([
      [c, "untriaged", 0],
      [b, "needsReview", 0],
      [a, "needsReview", 1],
    ]);
    reopened.close();
  });

  it("appends new PRs to the end of Untriaged and keeps messages in order", async () => {
    const store: Store = await Store.open(":memory:");
    const a: string = add(store, 1);
    const b: string = add(store, 2);
    expect(store.readOrder().untriaged).toEqual([a, b]);
    store.addMessage(a, "activity", "first");
    store.addMessage(a, "agent", "second");
    expect(store.listMessages(a).map((message) => message.body)).toEqual(["first", "second"]);
    store.close();
  });
});

describe("Store user tags", () => {
  it("adds trimmed tags in order and rejects empty, over-long, and duplicate tags", async () => {
    const store: Store = await Store.open(":memory:");
    const key: string = add(store, 1);
    store.updatePr(key, { triageTag: "Complex" });
    expect(store.addUserTag(key, "  perf ")).toEqual({ ok: true, tag: "perf" });
    expect(store.addUserTag(key, "Security")).toMatchObject({ ok: true });
    expect(store.addUserTag(key, "   ")).toMatchObject({ ok: false });
    expect(store.addUserTag(key, "x".repeat(33))).toMatchObject({ ok: false });
    expect(store.addUserTag(key, "PERF")).toMatchObject({ ok: false });
    expect(store.addUserTag(key, "complex")).toMatchObject({ ok: false });
    expect(store.addUserTag("o/r#99", "perf")).toMatchObject({ ok: false });
    expect(store.getPr(key)?.userTags).toEqual(["perf", "Security"]);
    expect(store.listPrs()[0].userTags).toEqual(["perf", "Security"]);
  });

  it("removes a tag case-insensitively and ignores unknown tags", async () => {
    const store: Store = await Store.open(":memory:");
    const key: string = add(store, 1);
    store.addUserTag(key, "perf");
    store.removeUserTag(key, "missing");
    store.removeUserTag(key, "PERF");
    expect(store.getPr(key)?.userTags).toEqual([]);
  });
});
