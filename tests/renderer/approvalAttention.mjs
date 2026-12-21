import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";

const out = fileURLToPath(new URL("../../out/", import.meta.url));
const userData = mkdtempSync(join(tmpdir(), "review-buddy-renderer-test-"));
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
const otherPr = {
  ...pr,
  key: "example/other#43",
  repo: "example/other",
  number: 43,
  title: "Other review",
  url: "https://github.com/example/other/pull/43",
};
const requests = [
  { id: 1, conversationId: "reviewer:Docs", tool: "the first read" },
  { id: 2, conversationId: "reviewer:Docs", tool: "the second read" },
  { id: 3, conversationId: "reviewer:Tests", tool: "the third read" },
].map((request) => ({
  ...request,
  key: pr.key,
  needsAttention: true,
  // Keep the second card below the approvals viewport until the reviewer scrolls to it.
  detail: "Example justification\n".repeat(36),
}));
const messages = ["Docs", "Tests"].map((reviewer, index) => ({
  id: index + 1,
  prKey: pr.key,
  reviewer,
  role: "agent",
  body: "Review in progress.",
  createdAt: new Date().toISOString(),
}));
const otherMessages = [];

async function run() {
  const window = new BrowserWindow({
    width: 1100,
    height: 640,
    webPreferences: { preload: join(out, "preload/index.js"), sandbox: true, contextIsolation: true },
  });
  const viewAttempts = [];
  const decisions = [];
  const unseenPermissionTimeouts = [];
  const viewedTimeouts = [];
  const viewedUpdates = [];
  let declineNextReviewView = false;
  let declineLiveReviewView = false;
  let declinedLiveReviewView = false;
  let delayedReply;
  let requestedDelayedReply = false;
  let reducedMotion = true;
  const reviewReplyId = 12;
  pr.reviewUpdateMessageId = reviewReplyId;
  for (let id = 4; id < 22; id++) {
    messages.push({
      id,
      prKey: pr.key,
      role: "agent",
      body: id === reviewReplyId ? "The recommendation changed here." : "Review context " + id,
      createdAt: new Date().toISOString(),
    });
  }
  const handle = (name, handler) => ipcMain.handle("rb:" + name, (_event, ...args) => handler(...args));
  handle("getSnapshot", () => ({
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
    permissions: requests,
    unseenPermissionTimeouts,
    proposals: [],
    chats: [],
    prs: [pr, otherPr],
  }));
  handle("showTip", () => null);
  handle("getMessages", async (key) => {
    if (key === pr.key && delayedReply) {
      requestedDelayedReply = true;
      await delayedReply.promise;
    }
    await delay(40);
    return key === pr.key ? messages : otherMessages;
  });
  handle("viewReviewUpdate", async (key, id) => {
    if (!window.isFocused()) return false;
    const replyFocused = await render(
      () =>
        document.activeElement?.matches(".thread [role=article]") &&
        document.activeElement.textContent.includes("The recommendation changed here."),
    );
    if (declineNextReviewView) {
      assert.equal(replyFocused, true, "initial reveal should focus the reply before acknowledgement");
      declineNextReviewView = false;
      return false;
    }
    if (declineLiveReviewView) {
      declinedLiveReviewView = true;
      return false;
    }
    viewedUpdates.push({ key, id, replyFocused });
    const updatedPr = key === pr.key ? pr : otherPr;
    if (id === updatedPr.reviewUpdateMessageId) delete updatedPr.reviewUpdateMessageId;
    window.webContents.send("rb:changed", {});
    return true;
  });
  handle("getIssues", () => []);
  handle("getPrFiles", () => null);
  handle("listSkills", () => []);
  handle("viewPermissionTimeout", (id) => {
    assert.ok(window.isFocused(), "only the focused window may acknowledge the notice");
    if (id < 0) return false;
    viewedTimeouts.push(id);
    unseenPermissionTimeouts.splice(
      unseenPermissionTimeouts.findIndex((notice) => notice.id === id),
      1,
    );
    window.webContents.send("rb:changed", {});
    return true;
  });
  handle("viewToolPermission", (id) => {
    viewAttempts.push(id);
    if (viewAttempts.length === 1) return false;
    const request = requests.find((request) => request.id === id);
    request.needsAttention = false;
    window.webContents.send("rb:changed", {});
    return true;
  });
  handle("decideTool", (id, allow) => decisions.push({ id, allow }));

  const render = (read, ...args) =>
    window.webContents.executeJavaScript(`(${read})(...${JSON.stringify(args)})`);
  const press = (keyCode) => {
    window.webContents.sendInputEvent({ type: "keyDown", keyCode });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode });
  };
  const waitForFocused = async (check, message) => {
    await waitFor(async () => {
      if (!(await render(() => document.hasFocus()))) {
        app.focus({ steal: true });
        window.focus();
        window.webContents.focus();
      }
      return check();
    }, message);
  };
  const focusReview = async () => {
    await waitForFocused(() => render(() => document.hasFocus()), "the review window should be focused");
  };
  const activatePr = async () => {
    await focusReview();
    await render(() => document.querySelector(".row").focus());
    press("Return");
  };
  const activeTab = () => document.querySelector('.review-tabs button[aria-pressed="true"]')?.textContent;
  const focusedCard = () => document.activeElement?.closest(".permission")?.querySelector("h2")?.textContent;
  const glowing = () => !!document.querySelector(".row.needs-approval");
  const pendingCount = () => document.querySelector(".approval-menu-button .badge-count")?.textContent;

  await window.loadFile(join(out, "renderer/index.html"));
  await waitFor(() => render(glowing), "unseen approvals should light the PR row");
  await render(() => document.fonts.ready.then(() => true));
  assert.equal(
    await render(() => document.querySelector(".row .needs-attention")?.textContent),
    "Needs attention",
  );

  assert.equal(await render(() => !!document.querySelector(".row.review-updated")), false);

  const foreground = new BrowserWindow({ width: 100, height: 100, show: false });
  await foreground.loadURL("about:blank");
  foreground.show();
  await waitFor(() => foreground.isFocused(), "the second window should have native focus");
  await render(() => document.querySelector(".row").click());
  await waitFor(
    () => render(() => document.querySelector(".permission h2")?.textContent === "Allow the first read?"),
    "the background window should render the first card",
  );
  await delay(150);
  assert.deepEqual(viewAttempts, [], "a background window must leave the approval unseen");
  foreground.hide();
  app.focus({ steal: true });
  window.focus();
  await waitFor(() => viewAttempts.length === 1, "focusing the window should observe the visible card");
  assert.equal(await render(activeTab), "Docs");
  assert.equal(await render(focusedCard), "Allow the first read?");
  assert.equal(requests[0].needsAttention, true);
  await waitFor(() => {
    if (!window.isFocused()) {
      app.focus({ steal: true });
      window.focus();
    }
    return !requests[0].needsAttention;
  }, "a visible card should retry a failed acknowledgement");
  assert.deepEqual(viewAttempts, [1, 1]);
  foreground.destroy();
  window.focus();
  await waitFor(() => render(() => document.hasFocus()), "the approval window should retain focus");
  assert.ok(await render(glowing), "the PR should stay lit while other approvals are unseen");

  await activatePr();
  await waitFor(() => !requests[1].needsAttention, "the next activation should reach the second Docs card");
  assert.equal(await render(activeTab), "Docs");
  assert.ok(await render(() => document.querySelector(".chat-permissions").scrollTop > 0));
  assert.equal(await render(focusedCard), "Allow the second read?");
  press("Tab");
  await waitFor(
    () => render(() => document.activeElement?.matches(".permission pre")),
    "Tab should move from the approval card to its first control",
  );
  assert.equal(await render(focusedCard), "Allow the second read?");
  assert.ok(await render(glowing), "the PR should stay lit while the Tests approval is unseen");

  await activatePr();
  await waitFor(async () => !(await render(glowing)), "viewing the last card should clear the PR glow");
  assert.equal(await render(activeTab), "Tests");
  assert.equal(await render(focusedCard), "Allow the third read?");
  assert.deepEqual(viewAttempts, [1, 1, 2, 3]);
  assert.equal(await render(pendingCount), "3", "viewed requests should all still be pending");

  const changeRepo = (repo) => {
    const filter = document.querySelector('select[aria-label="Filter by repository"]');
    filter.focus();
    filter.value = repo;
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  };
  await render(changeRepo, otherPr.repo);
  await waitFor(
    () => render(() => !document.querySelector(".content")),
    "filtering out the selected PR should close its pane",
  );
  await render(changeRepo, "all");
  await waitFor(
    () => render(() => document.querySelector(".permission h2")?.textContent === "Allow the third read?"),
    "clearing the filter should restore the pending approval",
  );
  assert.equal(
    await render(() => document.activeElement?.getAttribute("aria-label")),
    "Filter by repository",
    "restoring the approval pane should leave focus on the filter",
  );
  assert.deepEqual(decisions, [], "routing and viewing must leave approval decisions to the user");

  const reviewUpdated = () => !!document.querySelector(".row.review-updated");
  await waitFor(() => render(reviewUpdated), "the review update should remain after viewing the approvals");
  assert.equal(await render(() => document.querySelector(".row .needs-attention")), null);
  assert.deepEqual(viewedUpdates, []);

  reducedMotion = false;
  window.webContents.send("rb:changed", {});
  await waitFor(
    () => render(() => document.documentElement.dataset.reducedMotion !== "true"),
    "motion should be enabled",
  );
  assert.equal(
    await render(() => getComputedStyle(document.querySelector(".row.review-updated")).animationName),
    "none",
  );

  const topbarPosition = await render(() => {
    // Give the outer document a scroll range without changing the chat layout.
    const overflow = document.createElement("div");
    overflow.id = "viewport-overflow";
    overflow.style.height = "100vh";
    document.body.append(overflow);
    return document.querySelector(".topbar").getBoundingClientRect().top;
  });
  await activatePr();
  await waitFor(
    () => viewedUpdates.length === 1,
    "activating the row should reveal and acknowledge the review reply",
  );
  assert.deepEqual(viewedUpdates, [{ key: pr.key, id: reviewReplyId, replyFocused: true }]);
  assert.equal(await render(activeTab), "Agent");
  assert.equal(
    await render(() => document.querySelector(".topbar").getBoundingClientRect().top),
    topbarPosition,
    "revealing the review reply should keep the window header in place",
  );
  await render(() => document.querySelector("#viewport-overflow").remove());
  const targetInView = () => {
    const thread = document.querySelector(".thread");
    const reply = [...thread.querySelectorAll(".msg-slot")].find((slot) =>
      slot.textContent.includes("The recommendation changed here."),
    );
    return Math.abs(reply.getBoundingClientRect().top - thread.getBoundingClientRect().top) <= 1;
  };
  assert.ok(await render(targetInView), "the review reply should be at the top of the thread");
  await waitFor(async () => !(await render(reviewUpdated)), "the steady border should clear after reveal");

  pr.reviewUpdateMessageId = reviewReplyId;
  window.webContents.send("rb:changed", {});
  await waitFor(() => render(reviewUpdated), "the already loaded reply should have an update to open");
  await render(() => {
    const reply = [...document.querySelectorAll(".thread [role=article]")].find((slot) =>
      slot.textContent.includes("The recommendation changed here."),
    );
    reply.focus = () => {
      reply.dataset.focusAttempted = "true";
    };
  });
  await activatePr();
  await waitFor(
    () => render(() => !!document.querySelector("[data-focus-attempted]")),
    "keyboard activation should attempt to focus the already loaded reply",
  );
  assert.equal(viewedUpdates.length, 1, "the reply should stay unread if focusing fails");
  assert.ok(await render(reviewUpdated));

  await render(() => {
    delete document.querySelector("[data-focus-attempted]").focus;
  });
  await activatePr();
  await waitFor(() => viewedUpdates.length === 2, "keyboard activation should retry the focus transfer");
  assert.equal(viewedUpdates[1].replyFocused, true);
  await waitFor(async () => !(await render(reviewUpdated)), "the focused reply should clear the border");

  await render(() => document.querySelectorAll(".row")[1].click());
  await waitFor(
    () => render(() => document.querySelector(".thread .msg.activity")?.textContent === "No activity yet."),
    "the other PR should replace the loaded conversation",
  );
  delayedReply = Promise.withResolvers();
  pr.reviewUpdateMessageId = reviewReplyId;
  window.webContents.send("rb:changed", {});
  await waitFor(() => render(reviewUpdated), "the next update should light the unselected row");
  await render(() => document.querySelector(".row.review-updated").click());
  await waitFor(() => requestedDelayedReply, "opening the PR should request the delayed review reply");
  assert.equal(await render(() => document.querySelector(".thread [role=article]")), null);

  const otherWindow = new BrowserWindow({ width: 100, height: 100, show: false });
  await otherWindow.loadURL("about:blank");
  otherWindow.show();
  await waitFor(() => otherWindow.isFocused(), "another window should take native focus");
  delayedReply.resolve();
  await waitFor(
    () =>
      render(() =>
        document.querySelector(".thread")?.textContent.includes("The recommendation changed here."),
      ),
    "the reply should load in the background window",
  );
  assert.equal(window.isFocused(), false);
  assert.equal(viewedUpdates.length, 2, "a background window should leave the reply unread");
  assert.ok(await render(reviewUpdated));

  declineNextReviewView = true;
  otherWindow.hide();
  app.focus({ steal: true });
  window.focus();
  await waitFor(() => !declineNextReviewView, "returning to the window should attempt acknowledgement");
  assert.ok(await render(reviewUpdated), "a declined acknowledgement should leave the border visible");
  await render(() => document.querySelector('textarea[aria-label="Message the agent"]').focus());
  await waitFor(() => {
    if (!window.isFocused()) {
      app.focus({ steal: true });
      window.focus();
    }
    return viewedUpdates.length === 3;
  }, "the focused window should retry without reactivating the PR");
  assert.ok(await render(targetInView), "the review reply should be visible after switching windows");
  assert.equal(viewedUpdates[2].replyFocused, false);
  assert.equal(
    await render(() => document.activeElement?.getAttribute("aria-label")),
    "Message the agent",
    "retrying acknowledgement should leave focus in the composer",
  );
  await waitFor(
    async () => !(await render(reviewUpdated)),
    "the accepted acknowledgement should clear the border",
  );
  otherWindow.destroy();

  const composer = 'textarea[aria-label="Message the agent"]';
  const scrollThread = (toBottom) => {
    const thread = document.querySelector(".thread");
    thread.scrollTop = toBottom ? thread.scrollHeight : 0;
    thread.dispatchEvent(new Event("scroll"));
  };
  const appendReviewUpdate = (id, target = pr, conversation = messages) => {
    target.reviewUpdateMessageId = id;
    conversation.push({
      id,
      prKey: target.key,
      role: "agent",
      body: "New recommendation " + id,
      createdAt: new Date().toISOString(),
    });
    window.webContents.send("rb:changed", {});
  };

  await focusReview();
  await render((selector) => document.querySelector(selector).focus(), composer);
  await render(scrollThread, true);
  await render(() => {
    new MutationObserver(() => {
      if (document.querySelector(".row.selected.review-updated")) document.body.dataset.highlighted = "true";
    }).observe(document.querySelector(".queue"), {
      attributes: true,
      attributeFilter: ["class"],
      childList: true,
      subtree: true,
    });
  });
  pr.section = "quickGlance";
  appendReviewUpdate(22);
  await waitFor(
    () => viewedUpdates.some(({ id }) => id === 22),
    "a reply that arrives while following the conversation should be marked seen",
  );
  assert.equal(
    await render(() => document.activeElement?.matches('textarea[aria-label="Message the agent"]')),
    true,
  );
  assert.equal(
    await render(() => document.body.dataset.highlighted),
    undefined,
    "a live reply in view should never light the selected row",
  );

  reducedMotion = true;
  await render(scrollThread, false);
  const scrollBeforeArrival = await render(() => document.querySelector(".thread").scrollTop);
  appendReviewUpdate(23);
  await waitFor(
    () => render(() => document.querySelector(".thread").textContent.includes("New recommendation 23")),
    "the next reply should load while scrolled up",
  );
  await waitFor(() => render(reviewUpdated), "a reply below the viewport should show the border");
  const offscreenReply = await render(() => {
    const thread = document.querySelector(".thread");
    const reply = [...thread.querySelectorAll(".msg.agent")].at(-1);
    return {
      scrollTop: thread.scrollTop,
      belowViewport: reply.getBoundingClientRect().top >= thread.getBoundingClientRect().bottom,
    };
  });
  assert.deepEqual(offscreenReply, { scrollTop: scrollBeforeArrival, belowViewport: true });
  assert.equal(
    viewedUpdates.some(({ id }) => id === 23),
    false,
  );
  await render(scrollThread, true);
  await waitFor(
    () => viewedUpdates.some(({ id }) => id === 23),
    "scrolling to the reply should mark it seen without activating the card",
  );

  await render(() =>
    [...document.querySelectorAll("#settings button")]
      .find((button) => button.textContent === "Proposals")
      .click(),
  );
  await waitFor(() => render(() => !!document.querySelector("#proposals-title")), "the dialog should open");
  appendReviewUpdate(24);
  await waitFor(
    () => render(() => document.querySelector(".thread").textContent.includes("New recommendation 24")),
    "the reply should render behind the dialog",
  );
  assert.ok(await render(reviewUpdated), "the dialog should keep the reply unread");
  await render(() => document.querySelector(".overlay .dialog .buttons button").click());
  await waitFor(
    () => viewedUpdates.some(({ id }) => id === 24),
    "closing the dialog should acknowledge the visible reply",
  );

  await render(scrollThread, false);
  delayedReply = Promise.withResolvers();
  appendReviewUpdate(25);
  await waitFor(() => render(reviewUpdated), "the first update should light the row");
  await render(() => document.querySelector(".row.review-updated").click());
  messages.push({
    id: 26,
    prKey: pr.key,
    role: "agent",
    body: "Review context.\n\n".repeat(36),
    createdAt: new Date().toISOString(),
  });
  appendReviewUpdate(27);
  delayedReply.resolve();
  delayedReply = undefined;
  await waitFor(
    () => viewedUpdates.some(({ id }) => id === 25),
    "the row should reveal the requested reply when both messages load",
  );
  assert.equal(pr.reviewUpdateMessageId, 27, "the newer update should remain unread");
  await focusReview();
  await render(scrollThread, true);
  await waitFor(
    () => viewedUpdates.some(({ id }) => id === 27),
    "scrolling to the newer reply should acknowledge it after the earlier jump",
  );

  otherMessages.push({
    id: 28,
    prKey: otherPr.key,
    role: "reasoning",
    body: "Review reasoning.\n\n".repeat(48),
    createdAt: new Date().toISOString(),
  });
  await render(() =>
    [...document.querySelectorAll(".row")].find((row) => row.textContent.includes("Other review")).click(),
  );
  await waitFor(() => render(() => !!document.querySelector(".reasoning")), "the reasoning should load");
  await focusReview();
  await render(() => (document.querySelector(".reasoning").open = true));
  await render(scrollThread, false);
  appendReviewUpdate(29, otherPr, otherMessages);
  await waitFor(
    () => render(() => document.querySelector(".thread").textContent.includes("New recommendation 29")),
    "the reply should load below the expanded reasoning",
  );
  assert.ok(await render(reviewUpdated), "the reply below the reasoning should stay unread");
  assert.equal(await render(() => document.querySelector(".thread").scrollTop), 0);
  await render(() => (document.querySelector(".reasoning").open = false));
  await waitFor(
    () => viewedUpdates.some(({ id }) => id === 29),
    "collapsing the reasoning should acknowledge the reply without scrolling",
  );
  assert.equal(await render(() => document.querySelector(".thread").scrollTop), 0);

  await render((selector) => document.querySelector(selector).focus(), composer);
  await render(scrollThread, true);
  declineLiveReviewView = true;
  appendReviewUpdate(30, otherPr, otherMessages);
  await waitFor(() => declinedLiveReviewView, "the visible live reply should attempt acknowledgement");
  await waitFor(() => render(reviewUpdated), "declining the live acknowledgement should restore the border");
  assert.equal(await render((selector) => document.activeElement?.matches(selector), composer), true);
  declineLiveReviewView = false;
  await waitFor(() => {
    if (!window.isFocused()) {
      app.focus({ steal: true });
      window.focus();
    }
    return viewedUpdates.some(({ id }) => id === 30);
  }, "the visible live reply should retry acknowledgement without reactivating the PR");
  await waitFor(
    async () => !(await render(reviewUpdated)),
    "the successful live retry should clear the border",
  );
  assert.equal(await render((selector) => document.activeElement?.matches(selector), composer), true);

  const expired = requests.pop();
  const notice = { id: 31, key: pr.key, conversationId: expired.conversationId };
  unseenPermissionTimeouts.push(notice);
  messages.push({
    id: notice.id,
    prKey: pr.key,
    role: "system",
    reviewer: "Tests",
    body: "Permission escalation failed (timeout)",
    createdAt: new Date().toISOString(),
  });
  window.webContents.send("rb:changed", {});
  await waitFor(() => render(glowing), "an unread timeout should light the PR row");
  const covering = new BrowserWindow({ width: 100, height: 100, show: false });
  await covering.loadURL("about:blank");
  covering.show();
  await waitFor(() => covering.isFocused(), "the other window should take focus");
  await render(changeRepo, otherPr.repo);
  await waitFor(async () => !(await render(glowing)), "the affected PR should be filtered out");
  await render(() => {
    document.querySelector(".approval-menu-button").click();
    [...document.querySelectorAll("#approvals button")]
      .find((button) => button.textContent.includes("Permission escalation timed out"))
      .click();
  });
  const timeoutVisible = () =>
    document
      .querySelector(".thread .msg.system")
      ?.textContent.includes("Permission escalation failed (timeout)");
  await waitFor(
    () => render(timeoutVisible),
    "the Approvals menu should reveal the timeout in the filtered-out specialist chat",
  );
  assert.equal(await render(activeTab), "Tests");
  assert.equal(await render(() => document.querySelector(".permission")), null);
  assert.deepEqual(viewedTimeouts, []);
  await render(changeRepo, "all");
  await waitFor(() => render(glowing), "the background notice should still light the revealed row");
  covering.hide();
  await focusReview();
  await waitForFocused(
    () => viewedTimeouts.length === 1,
    "viewing the notice should acknowledge the timeout",
  );
  await waitFor(async () => !(await render(glowing)), "acknowledgement should clear the PR border");
  assert.deepEqual(viewedTimeouts, [notice.id]);
  assert.ok(await render(timeoutVisible), "the acknowledged notice should stay in the chat");
  covering.destroy();

  reducedMotion = false;
  messages.push({
    id: 32,
    prKey: pr.key,
    role: "agent",
    reviewer: "Tests",
    body: "Review context.\n\n".repeat(36),
    createdAt: new Date().toISOString(),
  });
  window.webContents.send("rb:changed", {});
  await waitFor(
    () =>
      render(
        () =>
          document.documentElement.dataset.reducedMotion !== "true" &&
          [...document.querySelectorAll(".thread .msg-slot:not(.enter) .msg.agent")].some((message) =>
            message.textContent.includes("Review context."),
          ),
      ),
    "the specialist thread should have motion enabled",
  );
  await render(scrollThread, false);
  await render(() => {
    const style = document.createElement("style");
    style.id = "slow-message-animation";
    style.textContent = ".msg-slot.enter { animation-duration: 5s !important; }";
    document.head.append(style);
  });
  unseenPermissionTimeouts.push({ ...notice, id: 33 });
  messages.push({ ...messages.find(({ id }) => id === notice.id), id: 33 });
  window.webContents.send("rb:changed", {});
  await waitFor(
    () =>
      render(
        () =>
          !!document.querySelector(".row.needs-approval") &&
          !!document.querySelector(".thread .msg-slot.enter .msg.system"),
      ),
    "the timeout should begin entering below the viewport",
  );
  await render(() => document.querySelector(".row.needs-approval").click());
  await waitForFocused(
    () => viewedTimeouts.includes(33),
    "the click should settle and reveal the notice below the viewport",
  );
  await waitFor(async () => !(await render(glowing)), "the visible notice should clear the border");

  await render(() => document.querySelector("#slow-message-animation").remove());
  const focusedRequest = { ...expired, id: 4, tool: "a focused read" };
  requests.push(focusedRequest);
  window.webContents.send("rb:changed", {});
  await waitFor(
    () => render(() => document.querySelector(".permission h2")?.textContent === "Allow a focused read?"),
    "the approval should be available to the keyboard",
  );
  await render(() => document.querySelector(".permission .primary").focus());
  requests.pop();
  unseenPermissionTimeouts.push({ ...notice, id: 34, requestId: focusedRequest.id });
  messages.push({ ...messages.find(({ id }) => id === notice.id), id: 34 });
  window.webContents.send("rb:changed", {});
  await waitFor(
    () =>
      render(
        () =>
          document.activeElement?.matches(".msg-slot") &&
          document.activeElement.textContent.includes("Permission escalation failed (timeout)"),
      ),
    "expiry should move focus from the removed approval to the timeout notice",
  );
  await waitForFocused(() => viewedTimeouts.includes(34), "the focused notice should be acknowledged");
  await waitFor(async () => !(await render(glowing)), "the acknowledgement should reach the queue");

  const saved = { ...notice, id: 35 };
  const pending = { ...notice, id: -5, conversationId: "reviewer:Docs", requestId: 5 };
  const noticeMessage = messages.find(({ id }) => id === notice.id);
  const pendingMessage = {
    ...noticeMessage,
    id: pending.id,
    reviewer: "Docs",
    permissionTimeoutRequestId: pending.requestId,
  };
  unseenPermissionTimeouts.push(saved, pending);
  messages.push({ ...noticeMessage, id: saved.id }, pendingMessage);
  window.webContents.send("rb:changed", {});
  await waitFor(() => render(glowing), "both notices should be waiting for acknowledgement");
  await render(() => document.querySelector(".row.needs-approval").click());
  await waitForFocused(
    () => viewedTimeouts.includes(saved.id),
    "the saved notice should be reachable while a different chat has a temporary notice",
  );
  await render(() => document.querySelector(".row.needs-approval").click());
  await waitFor(
    () =>
      render(
        () =>
          document.querySelector('.review-tabs button[aria-pressed="true"]')?.textContent === "Docs" &&
          document.activeElement?.matches(".msg-slot") &&
          document.activeElement.textContent.includes("Permission escalation failed (timeout)"),
      ),
    "the unsaved notice should hold focus while its write is retried",
  );
  await render(() => {
    window.focusedTimeoutNotice = document.activeElement;
  });
  unseenPermissionTimeouts[0] = { ...pending, id: 36 };
  messages[messages.indexOf(pendingMessage)] = {
    ...pendingMessage,
    id: 36,
    recoveredPermissionTimeout: true,
  };
  window.webContents.send("rb:changed", {});
  await waitForFocused(() => viewedTimeouts.includes(36), "the saved notice should still be acknowledged");
  assert.equal(
    await render(() => document.activeElement === window.focusedTimeoutNotice),
    true,
    "saving the notice should preserve its focused DOM node",
  );
}

async function waitFor(check, description) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail(description);
}

app
  .whenReady()
  .then(run)
  .then(() => {
    console.log("Approval renderer test passed.");
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
