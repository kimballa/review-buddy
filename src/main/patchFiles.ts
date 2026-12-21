import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { log } from "./log";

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

/** Private patch files that stay readable by this PR's agents throughout the app session. */
export class PatchFiles {
  private readonly directories = new Map<string, Map<string, string>>();

  save(key: string, parent: string, patch: string): string {
    const configured = parent || tmpdir();
    if (!isAbsolute(configured)) throw new Error("Enter an absolute patch temp directory.");
    try {
      const root = realpathSync(configured);
      const paths = this.directories.get(key) ?? new Map<string, string>();
      let directory = paths.get(root);
      if (!directory) {
        directory = mkdtempSync(join(root, "reviewbuddy-"));
        paths.set(root, directory);
        this.directories.set(key, paths);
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
      return path;
    } catch {
      throw new Error("ReviewBuddy could not save the full patch in " + configured + ".");
    }
  }

  roots(key: string): string[] {
    return [...(this.directories.get(key)?.values() ?? [])];
  }

  remove(key: string): void {
    for (const directory of this.roots(key)) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        log.warn("agent", "could not remove temporary patches for " + key);
      }
    }
    this.directories.delete(key);
  }

  close(): void {
    for (const key of this.directories.keys()) this.remove(key);
  }
}
