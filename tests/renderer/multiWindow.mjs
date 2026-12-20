import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, Menu } from "electron";

const userData = mkdtempSync(join(tmpdir(), "review-buddy-multi-window-test-"));
app.setPath("userData", userData);
app.setAppPath(fileURLToPath(new URL("../..", import.meta.url)));
process.env.REVIEWBUDDY_DEMO = "1";
process.on("unhandledRejection", (error) => {
  console.error(error);
  app.exit(1);
});
app.on("quit", () => {
  rmSync(userData, { recursive: true, force: true });
  rmSync(join(tmpdir(), `ReviewBuddy-demo-${process.pid}`), { recursive: true, force: true });
});

async function waitFor(read, reason, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(reason);
}

const render = (window, fn, ...args) =>
  window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);

async function waitForWindow(exclude, timeoutMs) {
  const window = await waitFor(
    () => BrowserWindow.getAllWindows().find((candidate) => candidate !== exclude && candidate.isVisible()),
    "the ReviewBuddy window should open",
    timeoutMs,
  );
  await waitFor(() => render(window, () => !!document.querySelector(".row")), "the queue should load");
  return window;
}

async function closeWindow(window) {
  const closed = once(window, "closed");
  window.close();
  await closed;
}

async function run() {
  await import("../../out/main/index.js");
  // The initial demo seeds six PRs using simulated GitHub latency.
  const first = await waitForWindow(undefined, 20_000);
  const fileMenu = Menu.getApplicationMenu().items.find(({ label }) => label === "File");
  const newWindow = fileMenu?.submenu.items.find(({ label }) => label === "New Window");
  assert.equal(newWindow?.accelerator, "CommandOrControl+N");
  newWindow.click({}, first, first.webContents);
  const second = await waitForWindow(first);

  const selectedTitle = () => document.querySelector(".row.selected .row-title")?.textContent;
  const initiallySelected = await waitFor(() => render(first, selectedTitle), "a PR should be selected");
  await render(
    second,
    (title) => {
      const rows = [...document.querySelectorAll(".row")];
      rows.find((row) => row.querySelector(".row-title").textContent !== title).click();
    },
    initiallySelected,
  );
  await waitFor(async () => {
    const selected = await render(second, selectedTitle);
    return selected && selected !== initiallySelected;
  }, "the second window should select a different PR");

  const key = "kimballa/review-buddy#1412";
  assert.equal(
    (await render(second, (key) => window.reviewBuddy.addUserTag(key, "from second window"), key)).ok,
    true,
  );
  await waitFor(
    () => render(first, () => document.querySelector(".queue").textContent.includes("from second window")),
    "a saved tag should appear in the other window",
  );
  assert.equal(await render(first, selectedTitle), initiallySelected);

  const firstDraft = await render(first, () => window.reviewBuddy.getSettings());
  const secondDraft = await render(second, () => window.reviewBuddy.getSettings());
  assert.equal(firstDraft.ok, true);
  assert.equal(secondDraft.ok, true);
  assert.equal(
    (
      await render(
        second,
        (revision) => window.reviewBuddy.saveSettings(revision, { theme: "light" }),
        firstDraft.revision,
      )
    ).ok,
    false,
    "a settings revision belongs to the window that opened it",
  );
  assert.deepEqual(
    await render(
      first,
      (revision) => window.reviewBuddy.saveSettings(revision, { theme: "light" }),
      firstDraft.revision,
    ),
    { ok: true },
  );
  await closeWindow(first);
  assert.deepEqual(
    await render(
      second,
      (revision) => window.reviewBuddy.saveSettings(revision, { cursor: "block" }),
      secondDraft.revision,
    ),
    { ok: true },
  );

  if (process.platform === "darwin") {
    await closeWindow(second);
    assert.equal(BrowserWindow.getAllWindows().length, 0);
    newWindow.click({});
    const reopened = await waitForWindow();
    assert.equal(await render(reopened, () => document.querySelector(".app").dataset.cursor), "block");
  }
  console.log("Multi-window checks passed");
}

run().then(
  () => app.quit(),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
