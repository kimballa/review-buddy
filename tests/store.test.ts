// Store persistence: drag-and-drop moves renumber positions contiguously and survive reopening the
// database file; conversation messages keep insertion order; user tags are trimmed, length-limited,
// case-insensitively unique (including against the agent's tag), ordered, and removable.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { initial } from "../src/main/migrations/initial";
import { messageReview } from "../src/main/migrations/messageReview";
import { reviewerRequests } from "../src/main/migrations/reviewerRequests";
import { Store } from "../src/main/store";
import { MAX_TOOL_PAYLOAD_BYTES } from "../src/main/toolPayload";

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
    ]);
    expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name='message_context'").get()).toBeUndefined();
    check.close();
  });

  it("adopts the timeout migration from before patch files were added", async () => {
    const file = tempDb();
    const store = await Store.open(file);
    const key = add(store, 1);
    const { id } = store.addMessage(key, "system", "Permission escalation failed (timeout)", {
      unseenPermissionTimeout: true,
    });
    store.close();
    const previous = new DatabaseSync(file);
    previous.exec(`
      DROP TABLE patch_files;
      ALTER TABLE prs DROP COLUMN last_patch_incomplete;
      DELETE FROM schema_migrations WHERE name IN ('023-patch-files', '025-memory-tool', '026-issue-responses', '027-issue-events', '028-done-at', '029-chat-retention');
      ALTER TABLE chats DROP COLUMN done_at;
      DROP TABLE codex_delete_pending;
      ALTER TABLE prs DROP COLUMN done_at;
      DROP TABLE issue_responses;
      ALTER TABLE messages DROP COLUMN issue_id;
      ALTER TABLE messages DROP COLUMN issue_event;
      UPDATE schema_migrations SET name = '023-permission-timeouts' WHERE name = '024-permission-timeouts';
    `);
    previous.close();

    const upgraded = await Store.open(file);
    expect(upgraded.getPr(key)).toBeDefined();
    expect(upgraded.unseenPermissionTimeouts()).toEqual([{ id, key, conversationId: "" }]);
    upgraded.close();
    const reopened = await Store.open(file);
    expect(reopened.unseenPermissionTimeouts()).toEqual([{ id, key, conversationId: "" }]);
    reopened.close();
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

it("persists one card per conversation, with daily and permanent suppression across chats", async () => {
  const file = tempDb();
  const store = await Store.open(file);
  expect(store.showTip("a", ["mcp", "checkout"], "2026-01-01")).toBe("mcp");
  expect(store.showTip("b", ["mcp", "checkout"], "2026-01-01")).toBe("checkout");
  store.dismissTip("a", false);
  store.dismissTip("b", true);
  store.close();
  const reopened = await Store.open(file);
  expect(reopened.showTip("c", ["mcp", "checkout"], "2026-01-01")).toBeNull();
  expect(reopened.showTip("a", ["mcp", "checkout"], "2026-01-02")).toBeNull();
  expect(reopened.showTip("c", ["checkout", "mcp"], "2026-01-02")).toBe("mcp");
  expect(reopened.showTip("c", ["mcp"], "2026-01-03")).toBeNull();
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
      store.rememberCodexThread(key, "thread");
      store.queueCodexArchive(key);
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
    expect(store.pendingCodexArchives()).toEqual([kept]);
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
    store.rememberCodexThread("chat:archived", "parent");
    store.rememberCodexThread("chat:archived", "child");
    store.rememberCodexThread("chat:open", "kept");

    expect(store.expiredConversations("2999-01-01")).toEqual(["chat:archived"]);
    store.deleteConversation("chat:archived");
    expect(store.listChats().map(({ key }) => key)).toEqual(["chat:open"]);
    expect(store.listMessages("chat:archived")).toEqual([]);
    expect(store.codexThreadsToDelete()).toEqual(["child", "parent"]);
    store.finishCodexDelete("child");
    expect(store.codexThreadsToDelete()).toEqual(["parent"]);

    store.setChatDone("chat:open", true);
    store.setChatDone("chat:open", false);
    expect(store.expiredConversations("2999-01-01")).toEqual([]);
    store.close();
  });
});
