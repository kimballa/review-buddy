// Screenshot capture for visual checks: renders each theme and writes PNGs, then the app quits.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { IPC } from "../shared/api";
import type { ThemePreference } from "../shared/types";
import { log } from "../core/log";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function shoot(window: BrowserWindow, directory: string, name: string): Promise<void> {
  const image = await window.webContents.capturePage();
  writeFileSync(join(directory, name), image.toPNG());
}

/** Checks how a discussion already in the demo store renders before and after disclosure. */
async function captureIssueDiscussion(window: BrowserWindow, directory: string): Promise<void> {
  await window.webContents.executeJavaScript(`
    (() => {
      const card = document.querySelector(".issue-discussion");
      const message = card?.closest(".msg.user");
      const feedback = message?.querySelector(":scope > .md")?.innerText;
      if (feedback !== "Can we get row counts before approving?" ||
          message.innerText.includes("Untrusted issue data")) {
        throw new Error("Expected the saved feedback outside the issue disclosure");
      }
      if (card.open || message.innerText.includes("The backfill runs in a single transaction.")) {
        throw new Error("Expected the saved finding to start collapsed");
      }
      const link = card.querySelector("a[href]");
      if (!link || link.tabIndex !== 0 || !link.hash.endsWith("R3-R6") ||
          link.pathname !== "/kimballa/review-buddy/pull/1412/files") {
        throw new Error("Expected a keyboard-accessible issue link to the recorded diff range");
      }
      message.scrollIntoView({ block: "nearest" });
    })()
  `);
  await shoot(window, directory, "review-buddy-discussion-collapsed.png");
  await window.webContents.executeJavaScript(`
    (() => {
      const card = document.querySelector(".issue-discussion");
      card.querySelector("summary").click();
      const message = card.closest(".msg.user");
      if (!card.open || !message.innerText.includes("The backfill runs in a single transaction.")) {
        throw new Error("Expected opening the disclosure to reveal the saved finding");
      }
      card.scrollIntoView({ block: "nearest" });
    })()
  `);
  await sleep(200);
  await shoot(window, directory, "review-buddy-discussion-expanded.png");
  await window.webContents.executeJavaScript('document.querySelector(".issue-discussion summary").click()');
}

/**
 * Captures the GitHub auth banner (demo with `REVIEWBUDDY_DEMO_GH_AUTH` set): shown at startup,
 * hidden after dismissal, and shown again after a Sync fails the same way.
 *
 * @param window Loaded app window.
 * @param directory Output directory; created when missing.
 * @returns Promise resolved after every PNG is written.
 */
export async function captureAuthBanner(window: BrowserWindow, directory: string): Promise<void> {
  mkdirSync(directory, { recursive: true });
  const bannerShown = (): Promise<boolean> =>
    window.webContents.executeJavaScript(`document.querySelector(".gh-banner") !== null`);
  await sleep(3500);
  for (const theme of ["dark", "light"] as const) {
    window.webContents.send(IPC.themeOverride, theme);
    await sleep(700);
    await shoot(window, directory, `review-buddy-gh-auth-${theme}.png`);
  }
  const atStart: boolean = await bannerShown();
  await window.webContents.executeJavaScript(`document.querySelector(".gh-banner-close").click()`);
  await sleep(300);
  const afterDismiss: boolean = await bannerShown();
  await window.webContents.executeJavaScript(`document.querySelector(".btn.sync").click()`);
  await sleep(2500);
  const afterSync: boolean = await bannerShown();
  log.info(
    "app",
    `capture: gh banner at start=${atStart} after dismiss=${afterDismiss} after sync=${afterSync}`,
  );
}

/**
 * Captures the window in dark and light themes (two dark frames to show the CI breathing animation),
 * then mid-drag frames in both themes to show the insertion line, a light frame mid-resize of the
 * queue column, a Sync in progress, the add-tag dialog, and dark frames at a small and a large window size.
 *
 * @param window Loaded app window.
 * @param directory Output directory; created when missing.
 * @returns Promise resolved after every PNG is written.
 */
export async function captureScreenshots(window: BrowserWindow, directory: string): Promise<void> {
  mkdirSync(directory, { recursive: true });
  // Let fonts load and the demo queue render, then open the PR with the richest conversation.
  await sleep(2500);
  await window.webContents.executeJavaScript(
    `[...document.querySelectorAll(".row")].find((row) => row.textContent.includes("#1412"))?.click()`,
  );
  await sleep(1500);
  const shots: Array<{ theme: ThemePreference; name: string; delay: number }> = [
    { theme: "dark", name: "review-buddy-dark.png", delay: 900 },
    { theme: "dark", name: "review-buddy-dark-breath.png", delay: 1300 },
    { theme: "light", name: "review-buddy-light.png", delay: 900 },
  ];
  for (const shot of shots) {
    window.webContents.send(IPC.themeOverride, shot.theme);
    await sleep(shot.delay);
    const image = await window.webContents.capturePage();
    writeFileSync(join(directory, shot.name), image.toPNG());
  }
  await captureIssueDiscussion(window, directory);
  await window.webContents.executeJavaScript('document.querySelector(".activity a").click()');
  await sleep(200);
  await window.webContents.executeJavaScript('document.querySelector(".prompt-toggle").click()');
  await sleep(200);
  await shoot(window, directory, "review-buddy-specialist.png");
  await window.webContents.executeJavaScript(
    'document.querySelector(".review-tabs > button:nth-child(2)").click()',
  );
  await sleep(200);
  await shoot(window, directory, "review-buddy-issues.png");
  await window.webContents.executeJavaScript('document.querySelector(".review-tabs > button").click()');
  await sleep(200);
  await window.webContents.executeJavaScript('document.querySelector("[aria-label=Settings]").click()');
  await sleep(200);
  await shoot(window, directory, "review-buddy-settings.png");
  await window.webContents.executeJavaScript(
    `[...document.querySelectorAll("#settings button")].find((button) => button.textContent === "Review agents").click()`,
  );
  await sleep(200);
  await window.webContents.executeJavaScript('document.querySelector(".reviewers .buttons button").click()');
  await sleep(200);
  await shoot(window, directory, "review-buddy-reviewers.png");
  await window.webContents.executeJavaScript(
    'document.querySelector(".reviewers .buttons button:nth-of-type(2)").click()',
  );
  // Synthetic drag: pick up the first row and hover the lower half of the third.
  await window.webContents.executeJavaScript(
    `window.__drag = new DataTransfer();
     document.querySelectorAll(".row")[0]?.dispatchEvent(
       new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: window.__drag }));`,
  );
  await sleep(200);
  await window.webContents.executeJavaScript(
    `(() => {
       const row = document.querySelectorAll(".row")[2];
       const rect = row.getBoundingClientRect();
       row.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true,
         dataTransfer: window.__drag, clientX: rect.left + 20, clientY: rect.bottom - 4 }));
     })()`,
  );
  for (const theme of ["dark", "light"] as const) {
    window.webContents.send(IPC.themeOverride, theme);
    await sleep(900);
    const image = await window.webContents.capturePage();
    writeFileSync(join(directory, `review-buddy-drag-${theme}.png`), image.toPNG());
  }
  await window.webContents.executeJavaScript(
    `document.querySelectorAll(".row")[0]?.dispatchEvent(new DragEvent("dragend", { bubbles: true }))`,
  );
  // Real mouse input (pointer capture rejects synthetic DOM events): drag the divider right and
  // capture while it is still held, then release so the width is saved.
  const x: number = await window.webContents.executeJavaScript(
    `Math.round(document.querySelector(".pane-divider").getBoundingClientRect().left + 4)`,
  );
  window.webContents.sendInputEvent({ type: "mouseMove", x, y: 500 });
  window.webContents.sendInputEvent({ type: "mouseDown", x, y: 500, button: "left", clickCount: 1 });
  for (let step = 1; step <= 10; step += 1) {
    window.webContents.sendInputEvent({
      type: "mouseMove",
      x: x + step * 12,
      y: 500,
      modifiers: ["leftbuttondown"],
    });
    await sleep(30);
  }
  await sleep(500);
  const resized = await window.webContents.capturePage();
  writeFileSync(join(directory, "review-buddy-resize-light.png"), resized.toPNG());
  window.webContents.sendInputEvent({ type: "mouseUp", x: x + 120, y: 500, button: "left", clickCount: 1 });
  await sleep(300);
  const saved: number = await window.webContents.executeJavaScript(
    `Math.round(document.querySelector(".pane-divider").getBoundingClientRect().left + 4)`,
  );
  log.info("app", `capture: divider moved from ${x} to ${saved}`);
  // Sync in progress: the icon spins until the (demo-delayed) poll settles.
  await window.webContents.executeJavaScript(`document.querySelector(".btn.sync").click()`);
  await sleep(400);
  const syncState: string = await window.webContents.executeJavaScript(
    `(() => { const b = document.querySelector(".btn.sync"); return b.className + " disabled=" + b.disabled + " busy=" + b.getAttribute("aria-busy") + " anim=" + getComputedStyle(b.querySelector(".sync-icon")).animationName; })()`,
  );
  log.info("app", `capture: syncing ${syncState}`);
  const syncShot = await window.webContents.capturePage();
  writeFileSync(join(directory, "review-buddy-syncing.png"), syncShot.toPNG());
  await sleep(1800);
  const syncAfter: string = await window.webContents.executeJavaScript(
    `document.querySelector(".btn.sync").className + " disabled=" + document.querySelector(".btn.sync").disabled`,
  );
  log.info("app", `capture: after sync ${syncAfter}`);
  // Add a user tag through the header's "+ TAG" dialog.
  await window.webContents.executeJavaScript(`document.querySelector(".pr-header .add-tag").click()`);
  await sleep(300);
  await window.webContents.insertText("perf-risk");
  await sleep(200);
  const tagDialog = await window.webContents.capturePage();
  writeFileSync(join(directory, "review-buddy-tag-dialog.png"), tagDialog.toPNG());
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  window.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  await sleep(600);
  const tags: string = await window.webContents.executeJavaScript(
    `[...document.querySelectorAll(".pr-header .user-tag")].map((chip) => chip.firstChild.textContent).join(",")`,
  );
  log.info("app", `capture: header user tags [${tags}]`);
  // Tooltip: real mouse hover over the selected row's CI dot, past the show delay.
  const dot: { x: number; y: number } = await window.webContents.executeJavaScript(
    `(() => { const r = document.querySelector(".row.selected .ci-dot").getBoundingClientRect();
       return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
  );
  window.webContents.sendInputEvent({ type: "mouseMove", x: dot.x, y: dot.y });
  await sleep(100);
  const early: boolean = await window.webContents.executeJavaScript(`!!document.querySelector(".tooltip")`);
  await sleep(250);
  const tip: string = await window.webContents.executeJavaScript(
    `document.querySelector(".tooltip")?.textContent ?? "(none)"`,
  );
  log.info("app", `capture: tooltip at 100ms=${early}, at 350ms "${tip}"`);
  await shoot(window, directory, "review-buddy-tooltip.png");
  window.webContents.sendInputEvent({ type: "mouseMove", x: dot.x + 300, y: dot.y + 200 });
  await sleep(300);
  // A sent message grows in from zero height while the view stays pinned to the bottom.
  await window.webContents.executeJavaScript(`document.querySelector(".composer textarea").focus()`);
  await window.webContents.insertText("Is the migration reversible?");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  window.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  const heights: number[] = [];
  for (let step = 0; step < 6; step += 1) {
    await sleep(60);
    heights.push(
      await window.webContents.executeJavaScript(
        `Math.round([...document.querySelectorAll(".msg-slot")].at(-1).getBoundingClientRect().height)`,
      ),
    );
    if (step === 1) await shoot(window, directory, "review-buddy-message-enter.png");
  }
  log.info("app", `capture: newest message heights every 60ms ${heights.join(",")}`);
  // Two-pane layout at a small and a large window size (the saved width clamps to 40% when small).
  window.webContents.send(IPC.themeOverride, "dark");
  for (const [width, height] of [
    [1000, 760],
    [1900, 1150],
  ]) {
    window.setContentSize(width, height);
    await sleep(1200);
    const layout: string = await window.webContents.executeJavaScript(
      `getComputedStyle(document.querySelector(".main")).gridTemplateColumns`,
    );
    log.info("app", `capture: ${width}x${height} grid columns ${layout}`);
    const image = await window.webContents.capturePage();
    writeFileSync(join(directory, `review-buddy-size-${width}.png`), image.toPNG());
  }
}
