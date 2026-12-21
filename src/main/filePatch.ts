import { createTwoFilesPatch } from "diff";
import type { ChangedFile } from "./github";

export function hasAllHunks(file: ChangedFile): boolean {
  if (!file.patch) return false;
  if (file.additions === undefined || file.deletions === undefined) return true;
  let additions = 0;
  let deletions = 0;
  for (const line of file.patch.split("\n")) {
    if (line.startsWith("+")) additions++;
    if (line.startsWith("-")) deletions++;
  }
  return additions === file.additions && deletions === file.deletions;
}

export function patchFromFiles(files: ChangedFile[], expectedCount: number): string {
  const notes = ["# Patch assembled from GitHub's per-file diffs."];
  if (files.length < expectedCount) {
    notes.push(`# GitHub returned ${files.length} of ${expectedCount} changed files.`);
  }
  const missing = files.filter((file) => !file.patch).length;
  if (missing) notes.push(`# ${missing} files have no textual hunks available. See their file headers.`);
  if (files.some((file) => file.patch && !hasAllHunks(file))) {
    notes.push("# Some per-file hunks are incomplete. See the corresponding file headers.");
  }
  const changes = files.map((file) => {
    const oldPath = JSON.stringify("a/" + (file.previousPath || file.path));
    const newPath = JSON.stringify("b/" + file.path);
    const header = [`diff --git ${oldPath} ${newPath}`, `# ${file.status}`];
    if (!file.patch) return [...header, "# No textual hunks available.", ""].join("\n");
    if (!hasAllHunks(file)) header.push("# GitHub returned incomplete hunks.");
    return [
      ...header,
      "--- " + (file.status === "added" ? "/dev/null" : oldPath),
      "+++ " + (file.status === "removed" ? "/dev/null" : newPath),
      file.patch.endsWith("\n") ? file.patch : file.patch + "\n",
    ].join("\n");
  });
  return notes.join("\n") + "\n\n" + changes.join("\n");
}

/** Reconstruct hunks from the exact before and after texts when GitHub omits a file patch. */
export function diffFileContents(before: string, after: string): string {
  if (before.includes("\0") || after.includes("\0")) return "";
  const patch = createTwoFilesPatch("before", "after", before, after, undefined, undefined, {
    timeout: 1_000,
  });
  const hunk = patch?.indexOf("\n@@ ") ?? -1;
  return hunk < 0 ? "" : (patch ?? "").slice(hunk + 1);
}
