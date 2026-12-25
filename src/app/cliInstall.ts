// Puts the packaged app's `review-buddy` command on the user's PATH with a symlink.

import { lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";

/** A link with a target like this was made for some copy of the app, so it may be repointed. */
const APP_SCRIPT: RegExp = /\/ReviewBuddy[^/]*\.app\/Contents\/Resources\/bin\/review-buddy$/;
/** Disk images and quarantined apps run from paths that later disappear. */
const TEMPORARY_LOCATION: RegExp = /^\/Volumes\/|\/AppTranslocation\//;

export type CliLinkResult = { status: "linked" | "current" } | { status: "skipped"; reason: string };

/**
 * Links `linkPath` to the app's CLI script. Creates the link, or repoints one left by another copy of
 * the app; anything else already at `linkPath` is left alone.
 *
 * @param script The `review-buddy` script inside the app bundle.
 * @param linkPath Where the command should appear, e.g. `~/.local/bin/review-buddy`.
 * @returns What was done.
 * @throws Error when the file system refuses.
 */
export function linkCli(script: string, linkPath: string): CliLinkResult {
  if (TEMPORARY_LOCATION.test(script))
    return { status: "skipped", reason: "the app is running from a temporary location" };
  const existing = lstatSync(linkPath, { throwIfNoEntry: false });
  if (existing) {
    const target = existing.isSymbolicLink() ? readlinkSync(linkPath) : undefined;
    if (target === script) return { status: "current" };
    if (target === undefined || !APP_SCRIPT.test(target))
      return { status: "skipped", reason: `${linkPath} already exists` };
  }
  mkdirSync(dirname(linkPath), { recursive: true });
  // Renaming over the old link replaces it in one step.
  const temporary = `${linkPath}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  symlinkSync(script, temporary);
  renameSync(temporary, linkPath);
  return { status: "linked" };
}
