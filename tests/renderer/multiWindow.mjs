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

const call = (window, method, ...args) =>
  render(window, (method, args) => window.reviewBuddy[method](...args), method, args);

const queueWidth = () => Number(document.querySelector(".pane-divider").getAttribute("aria-valuenow"));

const selectPr = (window, key) =>
  render(
    window,
    (key) => {
      document.querySelector(`button[aria-label="Open ${key} on GitHub"]`).closest(".row").click();
    },
    key,
  );

const editFields = (fields) => {
  for (const [selector, value] of Object.entries(fields)) {
    const field = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(field.constructor.prototype, "value").set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
};

async function checkReviewerDrafts(first, second) {
  for (const [window, name] of [
    [first, "Reviewer A"],
    [second, "Reviewer B"],
  ]) {
    await render(window, () => {
      document.querySelector('button[aria-label="Settings"]').click();
      [...document.querySelectorAll("#settings button")]
        .find((button) => button.textContent === "Review agents")
        .click();
    });
    await waitFor(() => render(window, () => !!document.querySelector(".reviewers")), "open review agents");
    await render(window, () => document.querySelector(".reviewers .buttons > button").click());
    await render(window, editFields, {
      ".reviewer-list details:last-child input": name,
      ".reviewer-list details:last-child textarea[rows='2']": "When needed",
      ".reviewer-list details:last-child textarea[rows='3']": "Review migrations.",
    });
  }
  const save = () => document.querySelector(".reviewers .buttons .primary").click();
  await render(first, save);
  await waitFor(() => render(first, () => !document.querySelector(".reviewers")), "save the first roster");
  await call(first, "setListWidth", 270);
  await waitFor(async () => (await render(second, queueWidth)) === 270, "refresh the second window");
  await render(second, save);
  await waitFor(
    () =>
      render(second, () =>
        document.querySelector(".reviewers [role=alert]")?.textContent.includes("review agents changed"),
      ),
    "reject the stale roster",
  );
  const { config } = await call(second, "getSnapshot");
  assert.deepEqual(config.reviewAgents.map(({ name }) => name).sort(), ["Migration Reviewer", "Reviewer A"]);
  await render(second, () =>
    [...document.querySelectorAll(".reviewers .buttons button")]
      .find((button) => button.textContent === "Cancel")
      .click(),
  );
}

async function checkDoneFilter(first, second) {
  const done = "kimballa/review-buddy#1377";
  const isSelected = (key) =>
    document.querySelector(".content")?.getAttribute("aria-label") === `Conversation for ${key}`;
  await selectPr(second, done);
  await waitFor(() => render(second, isSelected, done), "select the Done PR in the second window");
  await render(first, () => {
    [...document.querySelectorAll(".toggle")]
      .find((label) => label.textContent.trim() === "show done")
      .click();
  });
  await waitFor(async () => !(await call(second, "getSnapshot")).config.showDone, "save the default filter");
  await call(first, "setListWidth", 280);
  await waitFor(async () => (await render(second, queueWidth)) === 280, "refresh the second queue");
  assert.equal(await render(second, isSelected, done), true);
}

async function checkDivider(first, second) {
  const focus = async (window) => {
    app.focus({ steal: true });
    window.focus();
    await waitFor(() => render(window, () => document.hasFocus()), "focus the window");
  };
  await focus(first);
  await waitFor(() => call(first, "viewToolPermission", 0), "the focused window may acknowledge");
  assert.equal(await call(second, "viewToolPermission", 0), false);
  const key = "kimballa/review-buddy#1412";
  assert.equal(await call(first, "viewReviewUpdate", key, 1), true);
  assert.equal(await call(second, "viewReviewUpdate", key, 1), false);

  const initialWidth = await render(first, queueWidth);
  await render(first, () => document.querySelector(".pane-divider").focus());
  first.webContents.sendInputEvent({ type: "keyDown", keyCode: "Left" });
  await waitFor(
    async () => (await render(first, queueWidth)) === initialWidth - 16,
    "show the keyboard preview",
  );
  await focus(second);
  assert.deepEqual(await call(second, "setListWidth", 352), { ok: true });
  await waitFor(
    async () => (await render(first, queueWidth)) === 352,
    "receive the saved width after focus loss",
  );
}

async function checkRejectedSend(first, second, key) {
  await selectPr(second, key);
  await waitFor(() => render(second, () => !!document.querySelector(".review-tabs")), "load the PR tabs");
  await render(second, () =>
    [...document.querySelectorAll(".review-tabs button")]
      .find((button) => button.textContent.includes("Issues"))
      .click(),
  );
  await waitFor(
    () =>
      render(second, () => {
        const discuss = [...document.querySelectorAll("button")].find(
          (button) => button.textContent.trim() === "Discuss",
        );
        discuss?.click();
        return !!discuss;
      }),
    "discuss the saved issue",
  );
  await waitFor(
    () => render(second, () => !!document.querySelector(".issue-attachment")),
    "attach the issue",
  );
  const draft = "Keep this unsent question";
  await render(second, editFields, { ".composer textarea": draft });
  await render(
    second,
    (key) => {
      // Queue both IPC requests before the stale renderer can process the Stop tracking broadcast.
      const stopped = window.reviewBuddy.stopTracking(key);
      document.querySelector(".composer button.primary").click();
      return stopped;
    },
    key,
  );
  await waitFor(
    () =>
      render(
        second,
        () =>
          !document.querySelector(".content") &&
          document.querySelector(".banner")?.textContent.includes("no longer tracked"),
      ),
    "show the rejected send even after the conversation closes",
  );
  assert.equal((await call(first, "addPr", key)).ok, true);
  await waitFor(
    () =>
      render(
        second,
        () =>
          !!document.querySelector(".issue-attachment") &&
          document.querySelector(".composer textarea")?.value,
      ),
    "restore the conversation with its draft and attachment",
  );
  assert.equal(await render(second, () => document.querySelector(".composer textarea").value), draft);
  await render(second, () => document.querySelector(".composer button.primary").click());
  await waitFor(
    () =>
      render(
        second,
        () =>
          document.querySelector(".composer textarea")?.value === "" &&
          !document.querySelector(".issue-attachment"),
      ),
    "clear the draft and attachment after an accepted send",
  );
}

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

  await checkReviewerDrafts(first, second);
  await checkDoneFilter(first, second);
  await checkDivider(first, second);
  await checkRejectedSend(first, second, key);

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
    assert.equal(
      await render(
        reopened,
        () => !!document.querySelector('button[aria-label="Open kimballa/review-buddy#1377 on GitHub"]'),
      ),
      false,
    );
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
