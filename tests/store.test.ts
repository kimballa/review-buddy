// Store persistence: drag-and-drop moves renumber positions contiguously and survive reopening the
// database file; conversation messages keep insertion order; user tags are trimmed, length-limited,
// case-insensitively unique (including against the agent's tag), ordered, and removable.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrations } from "../src/core/migrations";
import { initial } from "../src/core/migrations/initial";
import { agentThreads } from "../src/core/migrations/agentThreads";
import { integerKeys } from "../src/core/migrations/integerKeys";
import { messageReview } from "../src/core/migrations/messageReview";
import { patchFiles } from "../src/core/migrations/patchFiles";
import { permissionTimeouts } from "../src/core/migrations/permissionTimeouts";
import { reviewerRequests } from "../src/core/migrations/reviewerRequests";
import { viewerTools } from "../src/core/migrations/viewerTools";
import { Store } from "../src/core/store";
import { MAX_TOOL_PAYLOAD_BYTES } from "../src/core/toolPayload";

const dirs: string[] = [];

function tempDb(): string {
  const dir: string = mkdtempSync(join(tmpdir(), "rb-store-"));
  dirs.push(dir);
  return join(dir, "state.sqlite");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Applies some of the migrations, leaving the database as an earlier version of the app would. */
async function applyMigrations(db: DatabaseSync, applied: typeof migrations): Promise<void> {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
  for (const migration of applied) {
    await migration.up({ name: migration.name, context: db });
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(migration.name);
  }
}

/** A PR row as stored before migration 030. */
const OLD_PR = `INSERT INTO prs (key, repo, number, title, url, state, section, position, added_at, updated_at)
  VALUES ('o/r#1', 'o/r', 1, 'PR 1', '', 'open', 'untriaged', 0, '2026-01-01T00:00:00.000Z',
    '2026-01-01T00:00:00.000Z')`;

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
  async function legacyDb(file: string): Promise<DatabaseSync> {
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, pr_key TEXT NOT NULL,
        role TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO messages VALUES (1,'o/r#1','agent','original','2026-12-18');
    `);
    // Creates the other original tables. Every conversation belongs to a PR.
    await initial.up({ name: initial.name, context: db });
    db.exec(OLD_PR);
    return db;
  }

  it.each([false, true])("upgrades an unversioned database once (side table: %s)", async (sideTable) => {
    const file = tempDb();
    const db = await legacyDb(file);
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
    const [message] = store.listMessages("o/r#1");
    expect(message).toMatchObject({
      id: 1,
      body: "original",
      reviewer: sideTable ? "Security" : undefined,
    });
    expect(message.hasPrompt).toBe(sideTable ? true : undefined);
    expect(store.messageDetails("o/r#1", 1)).toEqual(sideTable ? { prompt: "[PATCH]" } : null);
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
      "014-turn-pause",
      "015-review-update",
      "016-conversations",
      "017-reviewer-runs",
      "018-chat-titles",
      "019-chat-done",
      "020-codex-threads",
      "021-codex-archive-uncertainty",
      "022-first-look-pending",
      "023-patch-files",
      "024-permission-timeouts",
      "025-memory-tool",
      "026-issue-responses",
      "027-issue-events",
      "028-done-at",
      "029-chat-retention",
      "030-integer-keys",
      "031-agent-threads",
      "032-superseded-threads",
      "033-platform-tip",
      "034-viewer-tools",
    ]);
    expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name='message_context'").get()).toBeUndefined();
    check.close();
  });

  it("adopts the timeout migration from before patch files were added", async () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    await applyMigrations(db, [
      ...migrations.slice(0, migrations.indexOf(patchFiles)),
      { ...permissionTimeouts, name: "023-permission-timeouts" },
    ]);
    db.exec(OLD_PR);
    db.exec(`INSERT INTO messages (pr_key, role, body, created_at, unseen_permission_timeout)
      VALUES ('o/r#1', 'system', 'Permission escalation failed (timeout)', '', 1)`);
    db.close();

    const notices = [{ id: 1, key: "o/r#1", conversationId: "" }];
    const upgraded = await Store.open(file);
    expect(upgraded.getPr("o/r#1")).toBeDefined();
    expect(upgraded.unseenPermissionTimeouts()).toEqual(notices);
    upgraded.close();
    const reopened = await Store.open(file);
    expect(reopened.unseenPermissionTimeouts()).toEqual(notices);
    reopened.close();
  });

  it("moves existing data to integer keys", async () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    await applyMigrations(db, migrations.slice(0, migrations.indexOf(integerKeys)));
    db.exec(OLD_PR);
    const issue = JSON.stringify({ body: "finding", status: "open", file: "a.ts", line: 3, endLine: 4 });
    db.exec(`
      INSERT INTO chats (key, agent_thread_id, done, done_at)
        VALUES ('chat:a', 'chat-thread', 1, '2026-01-02T00:00:00.000Z');
      INSERT INTO codex_threads (conversation_key, thread_id, archived)
        VALUES ('chat:a', 'chat-thread', 1), ('o/r#1', 'child', 0);
      INSERT INTO codex_archive_pending VALUES ('chat:a');
      INSERT INTO issues (id, pr_key, source, data) VALUES (7, 'o/r#1', 'User', '${issue}');
      INSERT INTO issue_responses (pr_key, issue_id, message, head_sha) VALUES ('o/r#1', 7, 'why', 'abc');
      INSERT INTO messages (id, pr_key, role, body, created_at, launch, native_thread_id) VALUES
        (1, 'o/r#1', 'activity', 'Launching Old...', '', 'Old', 'child');
      INSERT INTO messages (id, pr_key, role, body, created_at, reviewer, native_thread_id, issue_id, issue_event)
        VALUES (2, 'o/r#1', 'agent', 'report', '', 'New', 'child', 7, 'created');
      INSERT INTO messages (id, pr_key, role, body, created_at, reviewer, launch, reviewer_request_id) VALUES
        (3, 'o/r#1', 'activity', 'Launching Docs...', '', NULL, 'Docs', 2),
        (4, 'o/r#1', 'agent', 'docs report', '', 'Docs', NULL, 2),
        (5, 'chat:a', 'user', 'hello', '', NULL, NULL, NULL),
        (6, 'gone/repo#1', 'user', 'belongs to nothing', '', NULL, NULL, NULL);
      UPDATE sqlite_sequence SET seq = 40 WHERE name = 'messages';
      UPDATE prs SET review_update_message_id = 4;
      INSERT INTO pending_chat_reviews (pr_key, request_id, head_sha, context) VALUES ('o/r#1', 2, 'abc', 'ctx');
      INSERT INTO patch_files VALUES ('o/r#1', '/tmp/a.patch');
      INSERT INTO pr_tags VALUES ('o/r#1', 'later', '2026-01-01T00:00:00.000Z');
      INSERT INTO proposals (pr_key, config_key, value_json, created_at) VALUES
        ('o/r#1', 'default_repo', '"o/r"', ''), ('', 'default_repo', '"o/r"', '');
      INSERT INTO conversation_tips (conversation, shown_on, tip) VALUES ('chat:a', '2026-01-02', 'mcp');
      UPDATE motd_tips SET added_at = '2026-01-01 12:30:00' WHERE tip = 'mcp';
    `);
    db.close();

    const store = await Store.open(file);
    expect(store.getPr("o/r#1")).toMatchObject({ userTags: ["later"], reviewUpdateMessageId: 4 });
    expect(store.listChats()).toEqual([{ detached: true, key: "chat:a", title: "hello", done: true }]);
    expect(store.listIssues("o/r#1")).toEqual([
      { id: 7, source: "User", body: "finding", status: "open", file: "a.ts", line: 3, endLine: 4 },
    ]);
    expect(store.issueResponses("o/r#1")).toMatchObject([{ issueId: 7, message: "why" }]);
    const [launch, report, docsLaunch, docsReport] = store.listMessages("o/r#1");
    // A native thread takes its newest name everywhere.
    expect(launch).toMatchObject({ body: "Launching New...", launch: "New", nativeThreadId: "child" });
    expect(report).toMatchObject({ reviewer: "New", nativeThreadId: "child", issueId: 7 });
    expect(docsLaunch).toMatchObject({ body: "Launching Docs...", launch: "Docs", reviewerRequestId: 2 });
    expect(docsReport).toMatchObject({ reviewer: "Docs", body: "docs report" });
    expect(store.pendingChatReview("o/r#1")).toMatchObject({ id: 2, head: "abc", context: "ctx" });
    expect(store.patchFiles("o/r#1")).toEqual(["/tmp/a.patch"]);
    expect(store.listPendingProposals().map(({ prKey }) => prKey)).toEqual(["o/r#1", ""]);
    expect(store.getAgentThread("chat:a")).toEqual({ platform: "codex", id: "chat-thread" });
    expect(store.pendingThreadArchives()).toEqual(["chat:a"]);
    expect(store.threadsNeedingArchiveChange("o/r#1", true)).toEqual([
      { platform: "codex", id: "child", archived: true },
    ]);
    expect(store.showTip("chat:a", ["mcp"], "2026-01-02")).toBe("mcp");
    // Ids are not reused, even those of rows that no longer exist.
    expect(store.addMessage("chat:a", "user", "again").id).toBe(41);
    store.close();

    const check = new DatabaseSync(file);
    expect(check.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(check.prepare("SELECT count(*) AS n FROM messages").get()?.n).toBe(6);
    expect(check.prepare("SELECT added_at FROM motd_tips WHERE tip = 'mcp'").get()?.added_at).toBe(
      "2026-01-01T12:30:00.000Z",
    );
    check.close();
  });

  it("keeps threads, and their links, when they gain a platform", async () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    await applyMigrations(db, migrations.slice(0, migrations.indexOf(agentThreads)));
    db.exec(`
      INSERT INTO chats (id, key) VALUES (1, 'chat:a'), (2, 'chat:b');
      INSERT INTO conversations (id, chat_id) VALUES (1, 1), (2, 2);
      INSERT INTO codex_threads (id, conversation_id, thread_id, archived, in_codex)
        VALUES (1, 1, 'main', 1, 1), (2, 1, 'child', 0, 1), (3, 2, 'fake-chat:b', 0, 0);
      UPDATE conversations SET agent_codex_thread_id = CASE id WHEN 1 THEN 1 ELSE 3 END;
      INSERT INTO reviewers (conversation_id, codex_thread_id, name) VALUES (1, 2, 'Sub');
      INSERT INTO messages (conversation_id, role, body, created_at, launched_reviewer_id)
        VALUES (1, 'activity', '', '', 1);
      INSERT INTO codex_archive_pending (conversation_id) VALUES (1);
      INSERT INTO codex_delete_pending (thread_id) VALUES ('gone');
    `);
    db.close();

    const store = await Store.open(file);
    expect(store.getAgentThread("chat:a")).toEqual({ platform: "codex", id: "main" });
    expect(store.getAgentThread("chat:b")).toEqual({ platform: "fake", id: "fake-chat:b" });
    expect(store.listMessages("chat:a")).toMatchObject([
      { body: "Launching Sub...", launch: "Sub", nativeThreadId: "child" },
    ]);
    expect(store.pendingThreadArchives()).toEqual(["chat:a"]);
    expect(store.threadsNeedingArchiveChange("chat:a", true)).toEqual([
      { platform: "codex", id: "child", archived: true },
    ]);
    expect(store.threadsToDelete()).toEqual([{ platform: "codex", id: "gone" }]);
    store.close();
    const check = new DatabaseSync(file);
    expect(check.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      check
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name LIKE '%codex%' OR sql LIKE '%codex\\_%' ESCAPE '\\'",
        )
        .all(),
    ).toEqual([]);
    check.close();
  });

  it("starts new PR threads so that agents get the viewer tools", async () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    await applyMigrations(db, migrations.slice(0, migrations.indexOf(viewerTools)));
    db.exec(`
      INSERT INTO prs (id, repo, number, title, url, state, section, position, added_at, updated_at)
        VALUES (1, 'o/r', 1, 'PR 1', '', 'open', 'untriaged', 0, '', '');
      INSERT INTO chats (id, key) VALUES (1, 'chat:a');
      INSERT INTO conversations (id, pr_id, chat_id) VALUES (1, 1, NULL), (2, NULL, 1);
      INSERT INTO agent_threads (id, conversation_id, thread_id, on_platform)
        VALUES (1, 1, 'pr-thread', 1), (2, 2, 'chat-thread', 1);
      UPDATE conversations SET agent_thread_id = id;
    `);
    db.close();
    const store = await Store.open(file);
    expect(store.getAgentThread("o/r#1")).toBeUndefined();
    expect(store.getAgentThread("chat:a")?.id).toBe("chat-thread");
    expect(store.threadArchivesToReconcile()).toEqual(["o/r#1"]);
    expect(store.threadsNeedingArchiveChange("o/r#1", false)).toEqual([
      expect.objectContaining({ id: "pr-thread", archived: true }),
    ]);
    store.close();
  });

  it("makes older started requests retryable without auto-queuing them", async () => {
    const file = tempDb();
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY)");
    for (const migration of [initial, messageReview, reviewerRequests]) {
      await migration.up({ name: migration.name, context: db });
      db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(migration.name);
    }
    db.exec(OLD_PR);
    db.prepare(
      "INSERT INTO messages (pr_key, role, body, created_at, reviewer_request) VALUES (?, 'agent', '', '', 'started')",
    ).run("o/r#1");
    db.close();

    const store = await Store.open(file);
    expect(store.listMessages("o/r#1")[0].reviewerRequest).toBe("retry");
    expect(store.unfinishedReviewerRequests()).toEqual([]);
    store.close();
  });

  it.skipIf(process.platform === "win32")(
    "keeps new and existing conversation databases private inside a shared data directory",
    async () => {
      const shared = dirname(tempDb());
      chmodSync(shared, 0o755);
      const directory = join(shared, "ReviewBuddy");
      const file = join(directory, "state.sqlite");
      const paths = [file, file + "-wal", file + "-shm"];
      const mode = (path: string): number => statSync(path).mode & 0o777;
      const store = await Store.open(file);
      try {
        store.addMessage(add(store, 1), "user", "Saved conversation");
        expect(mode(directory)).toBe(0o700);
        expect(paths.map(mode)).toEqual([0o600, 0o600, 0o600]);

        chmodSync(directory, 0o755);
        for (const path of paths) chmodSync(path, 0o644);
        if (process.platform === "darwin") {
          execFileSync("/bin/chmod", ["+a", "everyone allow list,search", directory]);
          execFileSync("/bin/chmod", ["+a", "everyone allow read", ...paths]);
        }
        const reopened = await Store.open(file);
        try {
          expect(mode(shared)).toBe(0o755);
          expect(mode(directory)).toBe(0o700);
          expect(paths.map(mode)).toEqual([0o600, 0o600, 0o600]);
          if (process.platform === "darwin") {
            const listing = execFileSync("/bin/ls", ["-lde", directory, ...paths], { encoding: "utf8" });
            expect(listing).not.toContain("everyone allow");
          }
          expect(reopened.listMessages("o/r#1")[0].body).toBe("Saved conversation");
        } finally {
          reopened.close();
        }
      } finally {
        store.close();
      }
    },
  );

  it.skipIf(process.platform !== "win32")(
    "restricts Windows state to the owner with inheritable access",
    async () => {
      const file = join(dirname(tempDb()), "ReviewBuddy", "state.sqlite");
      const store = await Store.open(file);
      try {
        store.addMessage(add(store, 1), "user", "Private conversation");
        const powershell = join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        );
        const script = `
        $ErrorActionPreference = 'Stop'
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        foreach ($path in (ConvertFrom-Json $env:REVIEWBUDDY_TEST_STATE_PATHS)) {
          $acl = Get-Acl -LiteralPath $path
          $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
          if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid -or $rules[0].AccessControlType -ne 'Allow') {
            throw "Unexpected state access rules: $path"
          }
        }
      `;
        execFileSync(
          powershell,
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(script, "utf16le").toString("base64"),
          ],
          {
            env: {
              ...process.env,
              REVIEWBUDDY_TEST_STATE_PATHS: JSON.stringify([
                dirname(file),
                file,
                file + "-wal",
                file + "-shm",
              ]),
            },
            windowsHide: true,
          },
        );
      } finally {
        store.close();
      }
    },
  );

  it("bounds tool previews and loads them by conversation and message", async () => {
    const store = await Store.open(":memory:");
    const key = add(store, 1);
    const other = add(store, 2);
    const payload = "🧪".repeat(MAX_TOOL_PAYLOAD_BYTES);
    store.recordToolActivity(key, "Reading files.", { id: "example", input: payload, output: payload }, {});
    const [message] = store.listMessages(key);
    expect(message.toolCall).toBe("complete");
    expect(JSON.stringify(message)).not.toContain("🧪");
    expect(store.messageDetails(other, message.id)).toBeNull();
    const saved = store.messageDetails(key, message.id)?.toolCall;
    expect(saved?.input).toMatch(/^🧪+\n… \[truncated at 10 kB\]$/u);
    expect(Buffer.byteLength(saved!.input)).toBeLessThanOrEqual(MAX_TOOL_PAYLOAD_BYTES);
    expect(saved?.output).toBe(saved?.input);
    store.close();
  });

  it("rolls back schema and ledger together when a migration fails", async () => {
    const file = tempDb();
    const db = await legacyDb(file);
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

it("persists one card per conversation, with daily and permanent suppression across chats", async () => {
  const file = tempDb();
  const store = await Store.open(file);
  for (const name of ["a", "b", "c"]) store.createChat(`chat:${name}`);
  expect(store.showTip("chat:a", ["mcp", "checkout"], "2026-01-01")).toBe("mcp");
  expect(store.showTip("chat:b", ["mcp", "checkout"], "2026-01-01")).toBe("checkout");
  store.dismissTip("chat:a", false);
  store.dismissTip("chat:b", true);
  store.close();
  const reopened = await Store.open(file);
  expect(reopened.showTip("chat:c", ["mcp", "checkout"], "2026-01-01")).toBeNull();
  expect(reopened.showTip("chat:a", ["mcp", "checkout"], "2026-01-02")).toBeNull();
  expect(reopened.showTip("chat:c", ["checkout", "mcp"], "2026-01-02")).toBe("mcp");
  expect(reopened.showTip("chat:c", ["mcp"], "2026-01-03")).toBeNull();
  reopened.createChat("chat:d");
  expect(reopened.showTip("chat:d", ["platform"], "2026-01-03")).toBe("platform");
  reopened.close();
});

describe("retention of finished PRs", () => {
  const cutoff = "2026-02-01T00:00:00.000Z";

  async function setup(): Promise<{ store: Store; at: (month: number) => void }> {
    let month = 0;
    const store = await Store.open(":memory:", () => new Date(Date.UTC(2026, month, 1)));
    return { store, at: (next) => (month = next) };
  }

  it("dates a PR from when it last entered Done or stopped being tracked", async () => {
    const { store, at } = await setup();
    const [done, stopped, active] = [add(store, 1), add(store, 2), add(store, 3)];
    store.movePr(done, "done", 0);
    store.stopTracking(stopped);
    expect(store.expiredConversations(cutoff)).toEqual([done, stopped]);

    // Reordering within Done keeps the original time; leaving and returning restarts it.
    at(2);
    store.movePr(done, "done", 0);
    expect(store.expiredConversations(cutoff)).toContain(done);
    store.movePr(done, "needsReview", 0);
    expect(store.expiredConversations(cutoff)).not.toContain(done);
    store.movePr(done, "done", 0);
    expect(store.expiredConversations(cutoff)).toEqual([stopped]);

    // Tracking again clears the time, and stopping again restarts it.
    store.restorePr(stopped);
    expect(store.expiredConversations("2027-01-01")).toEqual([done]);
    store.stopTracking(stopped);
    expect(store.expiredConversations(cutoff)).toEqual([]);
    expect(store.getPr(active)).toBeDefined();
    store.close();
  });

  it("deletes a PR with everything stored for it and leaves other PRs alone", async () => {
    const { store } = await setup();
    const keys = [add(store, 1), add(store, 2)];
    for (const key of keys) {
      expect(store.addUserTag(key, "later")).toMatchObject({ ok: true });
      const issue = store.createIssue(key, "User", { body: "finding", status: "open" });
      store.addIssueResponse(key, issue.id, "disagree", "abc");
      store.beginChatReview(key, "abc", "context");
      store.rememberPatchFile(key, "/tmp/x.patch");
      store.rememberThread(key, { platform: "codex", id: "thread" });
      store.queueThreadArchive(key);
      store.addProposal(key, "default_repo", "o/r", "why");
      store.showTip(key, ["mcp"], "2026-01-0" + key.at(-1));
      // These PR columns point back into the conversation.
      const { id } = store.addMessage(key, "agent", "Updated the review.");
      store.updatePr(key, { reviewUpdateMessageId: id });
      store.setReviewerSelectionRetry(key, "abc", "hash");
      store.updatePr(key, { lastReviewedSha: "abc" });
      expect(store.queueReviewerSelectionRetry(key, "Retry reviewer selection")).toBeDefined();
    }
    const [gone, kept] = keys;
    store.deleteConversation(gone);

    expect(store.getPr(gone)).toBeUndefined();
    expect(store.restorePr(gone)).toBeUndefined();
    expect(store.listMessages(gone)).toEqual([]);
    expect(store.listIssues(gone)).toEqual([]);
    expect(store.issueResponses(gone)).toEqual([]);
    expect(store.patchFiles(gone)).toEqual([]);
    expect(store.pendingChatReview(gone)).toBeUndefined();
    expect(store.pendingThreadArchives()).toEqual([kept]);
    expect(store.listPendingProposals().map(({ prKey }) => prKey)).toEqual([kept]);
    expect(store.getPr(kept)?.userTags).toEqual(["later"]);
    expect(store.listIssues(kept)).toHaveLength(1);
    expect(store.listMessages(kept)).not.toEqual([]);
    store.close();
  });

  it("expires archived chats and queues the Codex threads of what it deletes", async () => {
    const { store } = await setup();
    store.createChat("chat:archived");
    store.createChat("chat:open");
    store.setChatDone("chat:archived", true);
    store.addMessage("chat:archived", "user", "hello");
    store.rememberThread("chat:archived", { platform: "codex", id: "parent" });
    store.rememberThread("chat:archived", { platform: "codex", id: "child" });
    store.rememberThread("chat:open", { platform: "codex", id: "kept" });

    expect(store.expiredConversations("2999-01-01")).toEqual(["chat:archived"]);
    store.deleteConversation("chat:archived");
    expect(store.listChats().map(({ key }) => key)).toEqual(["chat:open"]);
    expect(store.listMessages("chat:archived")).toEqual([]);
    expect(store.threadsToDelete().map(({ id }) => id)).toEqual(["child", "parent"]);
    store.finishThreadDelete("child");
    expect(store.threadsToDelete().map(({ id }) => id)).toEqual(["parent"]);

    store.setChatDone("chat:open", true);
    store.setChatDone("chat:open", false);
    expect(store.expiredConversations("2999-01-01")).toEqual([]);
    store.close();
  });
});

it("follows the database rules in every table", async () => {
  const file = tempDb();
  (await Store.open(file)).close();
  const db = new DatabaseSync(file, { readOnly: true });
  const tables = db
    .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all();
  // Ids that something outside the database assigns.
  const external = ["agent_threads.thread_id", "agent_delete_pending.thread_id", "messages.tool_call_id"];
  for (const { name, sql } of tables) {
    const table = String(name);
    expect(sql, table).toMatch(/\bid INTEGER PRIMARY KEY AUTOINCREMENT\b/);
    const keys = db.prepare("SELECT * FROM pragma_foreign_key_list(?)").all(table);
    for (const key of keys) {
      const column = `${table}.${key.from}`;
      expect(key.to, column).toBe("id");
      expect(String(key.from), column).toMatch(new RegExp(`(^|_)${String(key.table).replace(/s$/, "")}_id$`));
    }
    const referring = new Set(keys.map((key) => String(key.from)));
    for (const { name: field, type } of db
      .prepare("SELECT name, type FROM pragma_table_xinfo(?)")
      .all(table)) {
      const column = `${table}.${field}`;
      if (String(field).endsWith("_id") && !external.includes(column)) {
        expect(referring.has(String(field)), `${column} needs a foreign key`).toBe(true);
      }
      if (/(_at|_on|_seen)$/.test(String(field))) expect(type, column).toBe("DATETIMETZ");
    }
  }
  db.close();
});
