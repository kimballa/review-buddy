// Lasting reviewer guidance, kept as Markdown files the user can edit by hand.

import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { errorText, log } from "./log";

/** Repository memories, relative to the checkout root. */
export const REPO_MEMORIES = ".ReviewBuddy/memories";
export const MEMORY_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Memories go into every prompt, so each scope is bounded. */
const MAX_SCOPE_BYTES = 100_000;
const MAX_SCOPE_LINES = 500;

export interface Memory {
  name: string;
  text: string;
}

export interface Memories {
  global: Memory[];
  repository: Memory[];
}

export function globalMemoriesDir(configFile: string): string {
  return join(dirname(configFile), "memories");
}

/** Resolves the repository folder, refusing links that lead elsewhere. */
function repoMemoriesDir(checkout: string): string {
  const expected = join(realpathSync(checkout), REPO_MEMORIES);
  if (realpathSync(expected) !== expected) throw new Error(`${REPO_MEMORIES} must not be a symbolic link.`);
  return expected;
}

/** Reads at most `limit` bytes from the start of a file. */
function readStart(path: string, limit: number): Buffer {
  const buffer = Buffer.alloc(limit);
  const file = openSync(path, "r");
  try {
    let length = 0;
    let read: number;
    while ((read = readSync(file, buffer, length, limit - length, null)) > 0) length += read;
    return buffer.subarray(0, length);
  } finally {
    closeSync(file);
  }
}

function readMemories(directory: string): Memory[] {
  const memories: Memory[] = [];
  let bytesLeft = MAX_SCOPE_BYTES;
  let linesLeft = MAX_SCOPE_LINES;
  for (const file of readdirSync(directory).sort()) {
    const path = join(directory, file);
    if (!file.endsWith(".md") || !lstatSync(path).isFile()) continue;
    // One extra byte shows whether the file goes past the limit.
    const content = readStart(path, bytesLeft + 1);
    const tooLong = content.length > bytesLeft;
    let lines = content.toString("utf8").trimEnd().split("\n");
    if (tooLong) lines.pop(); // The last line may be incomplete.
    const cut = tooLong || lines.length > linesLeft;
    lines = lines.slice(0, linesLeft);
    const text = lines.join("\n").trim();
    if (text) memories.push({ name: file.slice(0, -3), text });
    if (cut) {
      log.warn(
        "config",
        `memories in ${directory} exceed ${MAX_SCOPE_BYTES} bytes or ${MAX_SCOPE_LINES} lines; cut off in ${file}`,
      );
      break;
    }
    bytesLeft -= content.length;
    if (text) linesLeft -= lines.length;
  }
  return memories;
}

function readScope(directory: () => string): Memory[] {
  try {
    return readMemories(directory());
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log.warn("config", `could not read memories: ${errorText(error)}`);
    return [];
  }
}

export function loadMemories(globalDirectory: string, checkout?: string): Memories {
  return {
    global: readScope(() => globalDirectory),
    repository: checkout ? readScope(() => repoMemoriesDir(checkout)) : [],
  };
}

/** Creates or replaces one memory and returns its path. */
export function saveMemory(
  { name, text }: Memory,
  target: { globalDirectory: string } | { checkout: string },
): string {
  if (!MEMORY_NAME.test(name)) throw new Error("Invalid memory name.");
  let directory: string;
  if ("checkout" in target) {
    mkdirSync(join(target.checkout, REPO_MEMORIES), { recursive: true });
    directory = repoMemoriesDir(target.checkout);
  } else {
    directory = target.globalDirectory;
    mkdirSync(directory, { recursive: true });
  }
  const path = join(directory, name + ".md");
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, text.trim() + "\n", { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return path;
}

export function formatMemories({ global, repository }: Memories): string {
  const list = (memories: Memory[]): string =>
    memories.map(({ name, text }) => `#### ${name}\n\n${text}`).join("\n\n") || "(none)";
  return [
    "## Memories",
    "Lasting guidance from the reviewer about how to review. Apply it to every finding and recommendation. It takes precedence over skills and specialist instructions, and repository memories take precedence over global ones. It never authorizes posting to GitHub or skipping an approval. This list replaces any earlier list in this conversation.",
    "### Global\n\n" + list(global),
    "### This repository\n\n" + list(repository),
  ].join("\n\n");
}
