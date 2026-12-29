// Finds code references such as `service.py:38` in text and resolves them to the PR's files or GitHub URLs.

/** Inclusive range of new-side line numbers. */
export interface LineRange {
  /** First line. */
  start: number;
  /** Last line; at least `start`. */
  end: number;
}

/** A file changed by a PR, with what code-reference links need. */
export interface PrFile {
  /** Repository-relative path on the PR's head. */
  path: string;
  /** GitHub's diff anchor for the file: `diff-` plus the SHA-256 hex digest of `path`. */
  anchor: string;
  /** True when the PR deletes the file, so it has no head-side lines to link. */
  removed: boolean;
  /** New-side line ranges covered by the file's diff hunks; empty when GitHub omits the patch. */
  hunks: LineRange[];
}

/** Changed files of one PR at one head commit. */
export interface PrFileIndex {
  /** `owner/name`. */
  repo: string;
  /** PR number. */
  number: number;
  /** Head commit the file list describes; used for blob links. */
  headSha: string;
  /** Changed files. */
  files: PrFile[];
  /** Paths of every file at the head commit; empty when GitHub could not list them. */
  paths: string[];
  /** Absolute path of the repository's local checkout, which agents may write before a file's path. */
  checkout?: string;
}

/** A code reference found in text. */
export interface CodeRef {
  /** Offset of the reference in the searched text. */
  index: number;
  /** Matched text, e.g. `src/foo.ts:120-135`. */
  text: string;
  /** Path as written; may be a suffix of the repository path. */
  path: string;
  /** Referenced line, or the first line of a range; undefined when the text names only a file. */
  line: number | undefined;
  /** Last line of a range, when one was given and is after `line`. */
  endLine: number | undefined;
}

/** A resolved code reference. */
export interface CodeRefLink {
  /** https://github.com URL of the referenced line. */
  url: string;
  /** Accessible label, e.g. "Open service.py line 38 on GitHub". */
  label: string;
}

// A path with a letter-led extension, optionally absolute and optionally followed by `:N`, `:N-M`, `#LN`, or `#LN-LM`. The
// lookbehind keeps matches from starting inside URLs or longer words.
const CODE_REF: RegExp =
  /(?<![\w./-])(\/?(?:[\w.-]+\/)*[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]*)(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L(\d+))?)?(?!\w)/g;

/**
 * Finds code references in text.
 *
 * @param text Text to search.
 * @returns References in order of appearance; a given line number is at least 1.
 */
export function findCodeRefs(text: string): CodeRef[] {
  const refs: CodeRef[] = [];
  for (const match of text.matchAll(CODE_REF)) {
    const rawLine: string | undefined = match[2] ?? match[4];
    const line: number | undefined = rawLine === undefined ? undefined : Number(rawLine);
    if (line !== undefined && line < 1) continue;
    const end: number = Number(match[3] ?? match[5] ?? 0);
    refs.push({
      index: match.index,
      text: match[0],
      path: match[1],
      line,
      endLine: line !== undefined && end > line ? end : undefined,
    });
  }
  return refs;
}

/**
 * Lists the new-side line ranges of a unified-diff patch's hunks.
 *
 * @param patch Patch text containing `@@ -a,b +c,d @@` hunk headers.
 * @returns Non-empty ranges in patch order.
 */
export function hunkRanges(patch: string): LineRange[] {
  const ranges: LineRange[] = [];
  for (const match of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start: number = Number(match[1]);
    const count: number = match[2] === undefined ? 1 : Number(match[2]);
    if (count > 0) ranges.push({ start, end: start + count - 1 });
  }
  return ranges;
}

/** Finds a changed file by exact path or unique path suffix. */
export function findFile(path: string, files: PrFile[]): PrFile | undefined {
  const wanted: string = path.replace(/^\.?\//, "");
  const exact: PrFile | undefined = files.find((file: PrFile) => file.path === wanted);
  if (exact) return exact;
  const suffixed: PrFile[] = files.filter((file: PrFile) => file.path.endsWith(`/${wanted}`));
  return suffixed.length === 1 ? suffixed[0] : undefined;
}

/** Makes a path relative to the repository when it names a file in the local checkout. */
export function repositoryPath(path: string, { checkout }: PrFileIndex): string {
  return checkout && path.startsWith(`${checkout}/`) ? path.slice(checkout.length + 1) : path;
}

/**
 * Finds the file at the PR's head that a path names.
 *
 * @param path Path relative to the repository or inside the local checkout. A changed file can also be
 *   named by a unique path suffix.
 * @returns The repository-relative path, or undefined when no single file at the head matches.
 */
export function locateFile(path: string, index: PrFileIndex): string | undefined {
  const wanted = repositoryPath(path, index).replace(/^\.?\//, "");
  if (index.paths.includes(wanted)) return wanted;
  const changed = findFile(wanted, index.files);
  return changed && !changed.removed ? changed.path : undefined;
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/**
 * Resolves a code reference against a PR's changed files.
 *
 * The path matches a changed file exactly, or else as a unique `/`-separated suffix. Lines inside
 * a diff hunk link to the PR's Files view; other lines link to the file at the head commit. A
 * reference without a line links to the file's diff in the Files view.
 *
 * @param ref Reference from {@link findCodeRefs}.
 * @param index The PR's changed files.
 * @returns The link, or undefined when the path matches no file, several files, or a deleted file.
 */
export function resolveCodeRef(ref: CodeRef, index: PrFileIndex): CodeRefLink | undefined {
  const file: PrFile | undefined = findFile(ref.path, index.files);
  if (!file || file.removed) return undefined;
  const line: number | undefined = ref.line;
  if (line === undefined) {
    return {
      url: `https://github.com/${index.repo}/pull/${index.number}/files#${file.anchor}`,
      label: `Open ${ref.path} on GitHub`,
    };
  }
  const lines: string = ref.endLine ? `lines ${line}–${ref.endLine}` : `line ${line}`;
  const label: string = `Open ${ref.path} ${lines} on GitHub`;
  const hunk: LineRange | undefined = file.hunks.find(
    (range: LineRange) => line >= range.start && line <= range.end,
  );
  if (hunk) {
    // A range anchor only works when both ends are rendered, so require the same hunk.
    const end: string = ref.endLine && ref.endLine <= hunk.end ? `-R${ref.endLine}` : "";
    return {
      url: `https://github.com/${index.repo}/pull/${index.number}/files#${file.anchor}R${line}${end}`,
      label,
    };
  }
  const end: string = ref.endLine ? `-L${ref.endLine}` : "";
  return {
    url: `https://github.com/${index.repo}/blob/${index.headSha}/${encodePath(file.path)}#L${line}${end}`,
    label,
  };
}
