// Directories a review may read, checked the same way for every platform.

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { checkoutPath, requireCanonicalCheckout } from "../config";

/** Whether `path` is `directory` or below it. Both must already be resolved. */
export function containsPath(directory: string, path: string): boolean {
  const suffix = relative(directory, path);
  return suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

/** Resolves a configured checkout, or throws when it is missing or reached through a symlink. */
export async function resolveCheckout(checkout: string, runtime: string): Promise<string> {
  const path = checkoutPath(checkout, runtime);
  let root: string;
  try {
    root = await realpath(path);
    if (!(await stat(root)).isDirectory()) throw new Error("Expected a directory.");
  } catch {
    throw new Error(`Repository working directory is unavailable: ${path}`);
  }
  requireCanonicalCheckout(path, root);
  return root;
}
