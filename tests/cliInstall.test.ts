import { mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkCli } from "../src/main/cliInstall";

const APP = "/Applications/ReviewBuddy.app/Contents/Resources/bin/review-buddy";

describe.skipIf(process.platform === "win32")("linkCli", () => {
  let root: string;
  let link: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "rb-link-"));
    link = join(root, ".local", "bin", "review-buddy");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("creates the link, then leaves it", () => {
    expect(linkCli(APP, link)).toEqual({ status: "linked" });
    expect(readlinkSync(link)).toBe(APP);
    expect(linkCli(APP, link)).toEqual({ status: "current" });
  });

  it("repoints a link left by another copy of the app", () => {
    linkCli(APP, link);
    const moved = "/Users/me/Apps/ReviewBuddy.app/Contents/Resources/bin/review-buddy";
    expect(linkCli(moved, link)).toEqual({ status: "linked" });
    expect(readlinkSync(link)).toBe(moved);
  });

  it("leaves a file or someone else's link alone", () => {
    linkCli(APP, link);
    rmSync(link);
    writeFileSync(link, "mine");
    expect(linkCli(APP, link)).toMatchObject({ status: "skipped" });
    rmSync(link);
    symlinkSync("/src/review-buddy/bin/review-buddy", link);
    expect(linkCli(APP, link)).toMatchObject({ status: "skipped" });
    expect(readlinkSync(link)).toBe("/src/review-buddy/bin/review-buddy");
  });

  it.each([
    "/Volumes/ReviewBuddy 0.1.0/ReviewBuddy.app/Contents/Resources/bin/review-buddy",
    "/private/var/folders/x/AppTranslocation/1/d/ReviewBuddy.app/Contents/Resources/bin/review-buddy",
  ])("does not link to a temporary location", (script) => {
    expect(linkCli(script, link)).toMatchObject({ status: "skipped" });
  });
});
