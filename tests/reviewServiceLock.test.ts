import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearServiceOwner,
  isServiceRunning,
  lockReviewService,
  serviceOwner,
  stopRunningService,
  writeServiceOwner,
} from "../src/main/reviewServiceLock";

/** Holds the lock as the service does, and exits on SIGTERM. */
const HOLDER = `
  const { DatabaseSync } = require("node:sqlite");
  const { writeFileSync } = require("node:fs");
  const file = process.argv[1];
  const lock = new DatabaseSync(file + ".service-lock");
  lock.exec("BEGIN EXCLUSIVE");
  writeFileSync(file + ".service.json", JSON.stringify({ pid: process.pid, headless: true, ready: true }));
  process.on("SIGTERM", () => { lock.close(); process.exit(0); });
  setInterval(() => {}, 1000);
  console.log("ready");
`;

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-lock-"));
  file = join(dir, "state.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("review service ownership", () => {
  it("reports the owner only while the lock is held", () => {
    expect(isServiceRunning(file)).toBe(false);
    const lock = lockReviewService(file)!;
    writeServiceOwner(file, { headless: true, ready: true });
    expect(isServiceRunning(file)).toBe(true);
    expect(serviceOwner(file)).toEqual({ pid: process.pid, headless: true, ready: true });
    // As after a crash: the record stays, but its pid must not be trusted.
    lock.close();
    expect(isServiceRunning(file)).toBe(false);
    expect(serviceOwner(file)).toBeUndefined();
    clearServiceOwner(file);
  });

  it("stops the process that holds the lock", async () => {
    const child = spawn(process.execPath, ["-e", HOLDER, file], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      await once(child.stdout, "data");
      expect(isServiceRunning(file)).toBe(true);
      expect(await stopRunningService(file)).toBe(true);
      expect(isServiceRunning(file)).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("does nothing when no service runs, even with a stale record", async () => {
    writeFileSync(file + ".service.json", JSON.stringify({ pid: process.pid, headless: true, ready: true }));
    expect(await stopRunningService(file)).toBe(false);
  });
});
