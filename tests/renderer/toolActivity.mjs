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
  ...history,
  ...[30, 31].map((index) => ({
    ...history[0],
    id: index + 1,
    role: "tool",
    body: "Reading files.",
    toolCall: { input: "cat notes.md", pending: true },
  })),
];

async function run() {
  const window = new BrowserWindow({
    width: 1100,
    height: 700,
    webPreferences: { preload: join(out, "preload/index.js"), sandbox: true, contextIsolation: true },
  });
  ipcMain.handle("rb:getSnapshot", () => ({
    autoApprove: false,
    activity: {},
    config: { theme: "dark", cursor: "bar", showDone: true, listWidth: 330, prefersReducedMotion: true },
    ghAuth: { problem: "none" },
    permissions: [],
    proposals: [],
    prs: [pr],
  }));
  ipcMain.handle("rb:getMessages", () => messages);
  ipcMain.handle("rb:getIssues", () => []);
  ipcMain.handle("rb:getPrFiles", () => null);
  ipcMain.handle("rb:listSkills", () => []);

  const render = (read, ...args) =>
    window.webContents.executeJavaScript(`(${read})(...${JSON.stringify(args)})`);
  const distanceFromBottom = () => {
    const thread = document.querySelector(".thread");
    return thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  };
  const complete = (index) => {
    messages[index].toolCall = { input: "cat notes.md", output: "Long tool result\n".repeat(40) };
    window.webContents.send("rb:changed", { prKey: pr.key });
  };

  await window.loadFile(join(out, "renderer/index.html"));
  await waitFor(() => render(() => document.querySelectorAll(".tool-announcement").length === 2));
  await render(() => {
    for (const toggle of document.querySelectorAll('button[aria-label="Toggle tool details"]'))
      toggle.click();
  });
  await waitFor(() =>
    render(() => document.querySelectorAll('.activity-details[data-expanded="true"]').length === 2),
  );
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

  await render(() => {
    document.querySelector(".thread").scrollTop = 0;
    return new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame));
  });
  complete(30);
  await waitFor(() =>
    render(() => document.querySelector("#activity-details-31").textContent.includes("Long tool result")),
  );
  assert.equal(await render(() => document.querySelector(".thread").scrollTop), 0);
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
