import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isServiceRunning,
  lockReviewService,
  serviceOwner,
  serviceReady,
  stopRunningService,
} from "../src/core/reviewServiceLock";

let dir: string;
let file: string;
let child: ChildProcess | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-lock-"));
  file = join(dir, "state.sqlite");
});
afterEach(() => {
  child?.kill("SIGKILL");
  child = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** Takes the lock in another process, drops every reference to it, and becomes ready after a while. */
async function holdElsewhere(readyAfterMs = 0): Promise<number> {
  const script = join(dir, "hold.ts");
  writeFileSync(
    script,
    `import { lockReviewService } from ${JSON.stringify(resolve("src/core/reviewServiceLock.ts"))};
     setTimeout(lockReviewService(${JSON.stringify(file)}, true)!.setReady, ${readyAfterMs});
     setInterval(() => (globalThis as any).gc(), 50);
     console.log("held");`,
  );
  child = spawn(process.execPath, ["--expose-gc", "--no-warnings", "scripts/runSource.mjs", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(child.stdout!, "data");
  return child.pid!;
}

describe.skipIf(process.platform === "win32")("review service lock", () => {
  it("names the process that holds it, and nobody once it is closed", () => {
    expect(isServiceRunning(file)).toBe(false);
    const lock = lockReviewService(file)!;
    expect(serviceOwner(file)).toEqual({ pid: process.pid, headless: false, ready: false });
    lock.setReady();
    expect(serviceOwner(file)).toMatchObject({ ready: true });
    lock.close();
    expect(isServiceRunning(file)).toBe(false);
    expect(serviceOwner(file)).toBeUndefined();
  });

  it("names another process, across garbage collection", async () => {
    const pid = await holdElsewhere(300);
    expect(serviceOwner(file)).toEqual({ pid, headless: true, ready: false });
    expect(await serviceReady(file, 5_000)).toBe(true);
    expect(serviceOwner(file)).toEqual({ pid, headless: true, ready: true });
    expect(lockReviewService(file)).toBeUndefined();
  });

  it("is released by a killed process, whose id no longer counts", async () => {
    await holdElsewhere();
    const exited = once(child!, "exit");
    child!.kill("SIGKILL");
    await exited;
    expect(serviceOwner(file)).toBeUndefined();
    expect(await stopRunningService(file)).toBe(false);
    lockReviewService(file)!.close();
  });

  it("leads stop to the process that holds it", async () => {
    await holdElsewhere();
    const exited = once(child!, "exit");
    expect(await stopRunningService(file)).toBe(true);
    expect(isServiceRunning(file)).toBe(false);
    expect((await exited)[1]).toBe("SIGTERM");
  });
});
