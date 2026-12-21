import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { log } from "./log";
import { protectPrivateDirectory } from "./statePermissions";
import type { Store } from "./store";

export function patchPreview(patch: string, maxBytes: number, maxLines: number): string {
  let end = 0;
  for (let line = 0; line < maxLines && end < patch.length; line++) {
    const newline = patch.indexOf("\n", end);
    end = newline < 0 ? patch.length : newline + 1;
    if (end > maxBytes) break;
  }
  const preview = patch.slice(0, Math.min(end, maxBytes + 1));
  if (Buffer.byteLength(preview) <= maxBytes) return preview;
  const bytes = Buffer.from(preview);
  let length = maxBytes;
  while ((bytes[length] & 0xc0) === 0x80) length--;
  return bytes.toString("utf8", 0, length);
}

/** Private patch files stay readable when a tracked PR's conversation resumes. */
export class PatchFiles {
  constructor(private readonly store: Store) {}

  save(key: string, parent: string, patch: string): string {
    const configured = parent || tmpdir();
    if (!isAbsolute(configured)) throw new Error("Enter an absolute patch temp directory.");
    try {
      const root = realpathSync(configured);
      let directory = this.roots(key).find((path) => dirname(path) === root);
      if (!directory) {
        directory = mkdtempSync(join(root, "reviewbuddy-"));
        try {
          protectPrivateDirectory(directory);
        } catch (error) {
          rmSync(directory, { recursive: true, force: true });
          throw error;
        }
      }
      const name = createHash("sha256").update(patch).digest("hex") + ".patch";
      const path = join(directory, name);
      if (!existsSync(path)) {
        try {
          writeFileSync(path, patch, { flag: "wx", mode: 0o600 });
        } catch (error) {
          rmSync(path, { force: true });
          throw error;
        }
      }
      this.store.rememberPatchFile(key, path);
      return path;
    } catch {
      throw new Error("ReviewBuddy could not save the full patch in " + configured + ".");
    }
  }

  roots(key: string): string[] {
    return [...new Set(this.store.patchFiles(key).map(dirname))].filter((directory) =>
      this.isPrivate(directory),
    );
  }

  lostFiles(key: string): boolean {
    return this.store.patchFiles(key).some((path) => !this.isReadable(path));
  }

  forgetMissing(key: string): void {
    for (const path of this.store.patchFiles(key)) {
      if (!this.isReadable(path)) this.store.forgetPatchFile(key, path);
    }
  }

  remove(key: string): void {
    for (const directory of this.roots(key)) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        log.warn("agent", "could not remove temporary patches for " + key);
      }
    }
  }

  private isReadable(path: string): boolean {
    try {
      return this.isPrivate(dirname(path)) && lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
    } catch {
      return false;
    }
  }

  private isPrivate(directory: string): boolean {
    try {
      if (!isAbsolute(directory) || !/^reviewbuddy-[a-zA-Z0-9]{6}$/.test(basename(directory))) return false;
      const stat = lstatSync(directory);
      return (
        stat.isDirectory() &&
        realpathSync(directory) === directory &&
        (!process.getuid || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0))
      );
    } catch {
      return false;
    }
  }
}
