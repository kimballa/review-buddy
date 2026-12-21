import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";

const out = fileURLToPath(new URL("../../out/", import.meta.url));
const userData = mkdtempSync(join(tmpdir(), "review-buddy-tool-activity-"));
app.setPath("userData", userData);
app.on("quit", () => rmSync(userData, { recursive: true, force: true }));

const pr = {
  key: "example/repo#42",
  repo: "example/repo",
  number: 42,
  title: "Example review",
  url: "https://github.com/example/repo/pull/42",
  author: "example",
  section: "needsReview",
  state: "open",
  headSha: "test",
  ciStatus: "none",
  userTags: [],
};
const history = Array.from({ length: 30 }, (_, index) => ({
  id: index + 1,
  prKey: pr.key,
  role: "activity",
  body: "Review activity.",
  createdAt: new Date().toISOString(),
}));
const messages = [
  { ...history[0], hasPrompt: true },
  ...history.slice(1),
  ...[30, 31].map((index) => ({
    ...history[0],
    id: index + 1,
    role: "tool",
    body: "Reading files.",
    toolCall: "pending",
  })),
];

async function run() {
  const window = new BrowserWindow({
    width: 1100,
    height: 700,
    webPreferences: { preload: join(out, "preload/index.js"), sandbox: true, contextIsolation: true },
  });
  const detailReads = [];
  let reducedMotion = true;
  const chats = [];
  const sent = [];
  ipcMain.handle("rb:newChat", () => {
    chats.push({ key: "chat:1", title: "New conversation", detached: true, done: false });
    window.webContents.send("rb:changed", {});
    return "chat:1";
  });
  ipcMain.handle("rb:sendMessage", (_event, key, body) => {
    sent.push([key, body]);
    return { ok: true };
  });
  ipcMain.handle("rb:getSnapshot", () => ({
    autoApprove: false,
    activity: {},
    config: {
      theme: "dark",
      cursor: "bar",
      showDone: true,
      listWidth: 330,
      prefersReducedMotion: reducedMotion,
    },
    ghAuth: { problem: "none" },
    permissions: [],
    unseenPermissionTimeouts: [],
    proposals: [],
    chats,
    prs: [pr],
  }));
  ipcMain.handle("rb:showTip", () => null);
  ipcMain.handle("rb:getMessages", (_event, key) => (key === pr.key ? messages : []));
  ipcMain.handle("rb:getMessageDetails", (_event, key, id) => {
    assert.equal(key, pr.key);
    detailReads.push(id);
    if (id === 1) return { prompt: "Read the patch." };
    return {
      toolCall: {
        input: "cat notes.md",
        output: messages[id - 1].toolCall === "complete" ? "Long tool result\n".repeat(40) : undefined,
      },
    };
  });
  ipcMain.handle("rb:getIssues", () => []);
  ipcMain.handle("rb:getPrFiles", () => null);
  ipcMain.handle("rb:listSkills", () => [
    "first-look",
    "setup-mcp",
    "tools:audit",
    "follow-up",
    "a".repeat(200),
    ...Array.from({ length: 12 }, (_, i) => "test-" + i),
  ]);

  const render = (read, ...args) =>
    window.webContents.executeJavaScript(`(${read})(...${JSON.stringify(args)})`);
  const distanceFromBottom = () => {
    const thread = document.querySelector(".thread");
    return thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  };
  const complete = (index) => {
    messages[index].toolCall = "complete";
    window.webContents.send("rb:changed", { prKey: pr.key });
  };

  await window.loadFile(join(out, "renderer/index.html"));
  await waitFor(() => render(() => document.querySelectorAll(".tool-announcement").length === 2));
  assert.deepEqual(detailReads, []);
  await render(() => document.querySelector('[aria-controls="activity-details-32"]').click());
  await waitFor(() =>
    render(() => document.querySelector("#activity-details-32").textContent.includes("cat notes.md")),
  );
  assert.deepEqual(detailReads, [32]);
  await render(() => {
    const thread = document.querySelector(".thread");
    thread.scrollTop = thread.scrollHeight;
    return new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame));
  });
  await waitFor(async () => (await render(distanceFromBottom)) < 2);

  complete(31);
  await waitFor(() =>
    render(() => document.querySelector("#activity-details-32").textContent.includes("Long tool result")),
  );
  assert.ok(
    (await render(distanceFromBottom)) < 2,
    "a growing tool result should keep a pinned chat at the bottom",
  );
  assert.deepEqual(
    await render(() => {
      const panel = document.querySelector("#activity-details-32");
      return {
        panelLive: panel.getAttribute("aria-live"),
        announcement: panel.parentElement.querySelector('[role="status"]').textContent,
      };
    }),
    { panelLive: "off", announcement: "Tool call finished." },
  );
  assert.deepEqual(detailReads, [32, 32], "only the open tool panel should fetch its completed result");

  await render(() => {
    document.querySelector(".thread").scrollTop = 0;
    return new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame));
  });
  complete(30);
  await waitFor(() =>
    render(() => document.querySelector(".tool-announcement").textContent.includes("finished")),
  );
  assert.deepEqual(detailReads, [32, 32], "a closed tool panel should not fetch its completed result");
  await render(() => document.querySelector('[aria-controls="activity-details-31"]').click());
  await waitFor(() =>
    render(() => document.querySelector("#activity-details-31").textContent.includes("Long tool result")),
  );
  assert.equal(await render(() => document.querySelector(".thread").scrollTop), 0);

  await render(() => document.querySelector('[aria-controls="activity-details-1"]').click());
  await waitFor(() =>
    render(() => document.querySelector("#activity-details-1").textContent.includes("Read the patch.")),
  );
  assert.deepEqual(detailReads, [32, 32, 31, 1]);

  reducedMotion = false;
  window.webContents.send("rb:changed", { prKey: pr.key });
  await waitFor(() => render(() => document.documentElement.dataset.reducedMotion === "false"));
  await render(() => {
    const thread = document.querySelector(".thread");
    const observer = new MutationObserver(() => {
      const slots = [...thread.querySelectorAll(".msg-slot.enter")];
      if (slots.length !== 2) return;
      observer.disconnect();
      window.statusAnimations = slots.map((slot) => {
        const status = slot.querySelector(".typed-line");
        return {
          singleLine: status.hasAttribute("data-single-line"),
          caret: getComputedStyle(status, "::after").content,
          animation: getComputedStyle(status).animationName,
          rowAnimation: getComputedStyle(slot).animationName,
        };
      });
    });
    observer.observe(thread, { childList: true, subtree: true });
  });
  messages.push(
    { ...history[0], id: 33, body: "Searching files." },
    { ...history[0], id: 34, body: "A long status that wraps across the conversation. ".repeat(8) },
  );
  window.webContents.send("rb:changed", { prKey: pr.key });
  await waitFor(() => render(() => !!window.statusAnimations));
  assert.deepEqual(await render(() => window.statusAnimations), [
    { singleLine: true, caret: '"▮"', animation: "type-line", rowAnimation: "msg-enter" },
    { singleLine: false, caret: "none", animation: "none", rowAnimation: "msg-enter" },
  ]);

  await render(() =>
    [...document.querySelectorAll(".queue-actions button")]
      .find((button) => button.textContent.trim() === "New conversation")
      .click(),
  );
  await waitFor(() =>
    render(() => document.querySelector(".thread")?.textContent.includes("Send a message")),
  );
  assert.deepEqual(sent, []);
  assert.equal(await render(() => document.querySelector(".pr-header .sync")), null);
  await render(() => document.querySelector(".composer textarea").focus());
  const key = (key) =>
    render(
      (key) =>
        document
          .querySelector(".composer textarea")
          .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
      key,
    );
  const value = () => render(() => document.querySelector(".composer textarea").value);
  const selected = () =>
    render(() => document.querySelector(".skill-picker [aria-selected=true]")?.textContent);
  await window.webContents.insertText("Hello /");
  await waitFor(selected);
  assert.deepEqual(
    await render(() => {
      const menu = document.querySelector(".skill-picker");
      const box = document.querySelector(".composer textarea").getBoundingClientRect();
      const rect = menu.getBoundingClientRect();
      return [
        rect.width === box.width,
        rect.bottom <= box.top,
        menu.scrollHeight > menu.clientHeight,
        menu.clientHeight / menu.firstElementChild.offsetHeight,
      ];
    }),
    [true, true, true, 10],
  );
  await key("ArrowDown");
  assert.equal(await selected(), "/first-look");
  await key("ArrowUp");
  assert.equal(await selected(), "/" + "a".repeat(200));
  await window.webContents.insertText("setp");
  assert.equal(await selected(), "/setup-mcp");
  await key("Enter");
  assert.equal(await value(), "Hello /setup-mcp ");
  await window.webContents.insertText("/fol");
  await key("Tab");
  assert.equal(await value(), "Hello /setup-mcp /follow-up ");
  await window.webContents.insertText("/");
  await key("Escape");
  assert.equal(await selected(), undefined);
  await window.webContents.insertText(" /");
  await render(() => {
    const row = document.querySelectorAll(".skill-picker [role=option]")[1];
    row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  assert.equal(await selected(), "/first-look");
  await render(() => document.querySelector(".skill-picker [aria-selected=true]").click());
  assert.equal(await value(), "Hello /setup-mcp /follow-up / /first-look ");
  await window.webContents.insertText("/tools:au");
  assert.equal(await selected(), "/tools:audit");
  await key("Tab");
  assert.equal(await value(), "Hello /setup-mcp /follow-up / /first-look /tools:audit ");
  assert.deepEqual(sent, []);
  await window.webContents.insertText("\n```r\n/");
  assert.equal(await selected(), undefined);
  const finalDraft = await value();
  await render(() =>
    document
      .querySelector(".composer textarea")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await waitFor(() => sent.length > 0);
  assert.deepEqual(sent, [["chat:1", finalDraft]]);
  await waitFor(async () => (await value()) === "");
}

async function waitFor(check) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail("Timed out waiting for the tool activity renderer");
}

app
  .whenReady()
  .then(run)
  .then(() => {
    console.log("Tool activity renderer test passed.");
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
