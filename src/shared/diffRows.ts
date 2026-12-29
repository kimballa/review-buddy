// Turns a file's unified-diff hunks into the rows of a side-by-side view.

import { diffArrays } from "diff";

/** Side of the diff that line numbers count on: `new` is the PR's head, `old` its base. */
export type DiffSide = "old" | "new";

/** Inclusive range of lines on one side of a diff. */
export interface DiffRange {
  start: number;
  end: number;
  side: DiffSide;
}

/** Part of a line; `mark` is set on whitespace that the change added or removed. */
export interface DiffSegment {
  text: string;
  mark: boolean;
}

/** One side of a row. */
export interface DiffCell {
  line: number;
  changed: boolean;
  segments: DiffSegment[];
  /** Set when the file ends here without a newline. */
  noNewline?: true;
}

/** A row; a side is absent where the other has no counterpart. */
export interface DiffRow {
  old?: DiffCell;
  new?: DiffCell;
}

export interface DiffHunk {
  /** The hunk's `@@` line. */
  header: string;
  rows: DiffRow[];
}

/** Longer lines are not compared character by character. */
const MAX_COMPARED_LINE = 2000;

function plain(text: string): DiffSegment[] {
  return [{ text, mark: false }];
}

/** Marks whitespace at the end of a line that has no counterpart to compare with. */
function markTrailing(text: string): DiffSegment[] {
  const end = text.trimEnd().length;
  // Every line of a CRLF file ends in a carriage return.
  if (end === text.replace(/\r$/, "").length) return plain(text);
  return [
    { text: text.slice(0, end), mark: false },
    { text: text.slice(end), mark: true },
  ].filter((segment) => segment.text);
}

/** Splits a line into words, single punctuation characters, and single whitespace characters. */
function tokens(text: string): string[] {
  return text.match(/\s|\w+|[^\s\w]/gu) ?? [];
}

function append(segments: DiffSegment[], text: string, mark: boolean): void {
  const last = segments.at(-1);
  if (last?.mark === mark) last.text += text;
  else segments.push({ text, mark });
}

/** Marks the whitespace that differs between a removed line and the line that replaced it. */
function compareLines(before: string, after: string): { old: DiffSegment[]; new: DiffSegment[] } {
  const unrelated = { old: markTrailing(before), new: markTrailing(after) };
  if (before.length > MAX_COMPARED_LINE || after.length > MAX_COMPARED_LINE) return unrelated;
  const result: { old: DiffSegment[]; new: DiffSegment[] } = { old: [], new: [] };
  let shared = 0;
  for (const { value, added, removed } of diffArrays(tokens(before), tokens(after))) {
    for (const token of value) {
      const space = /^\s/.test(token);
      if (!added && !removed && !space) shared += token.length;
      if (!added) append(result.old, token, !!removed && space);
      if (!removed) append(result.new, token, !!added && space);
    }
  }
  // Lines that merely landed on the same row would have nearly all of their whitespace marked.
  const longest = Math.max(before.replace(/\s/g, "").length, after.replace(/\s/g, "").length);
  return shared * 2 >= longest ? result : unrelated;
}

/**
 * Parses the hunks of one file's patch. Removed lines sit beside the added lines that follow them.
 *
 * @param patch Unified-diff text; anything before the first `@@` line is ignored.
 */
export function parseHunks(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let oldLine = 0;
  let newLine = 0;
  let removed: DiffCell[] = [];
  let added: DiffCell[] = [];
  let last: DiffCell[] = [];
  const text = (cell: DiffCell): string => cell.segments[0]?.text ?? "";
  const flush = (): void => {
    const rows = hunks.at(-1)?.rows;
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      const before = removed[index];
      const after = added[index];
      if (before && after) {
        const compared = compareLines(text(before), text(after));
        before.segments = compared.old;
        after.segments = compared.new;
      } else {
        const only = before ?? after;
        only.segments = markTrailing(text(only));
      }
      rows?.push({ ...(before && { old: before }), ...(after && { new: after }) });
    }
    removed = [];
    added = [];
  };
  for (const line of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      flush();
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      hunks.push({ header: line, rows: [] });
      continue;
    }
    if (!hunks.length) continue;
    const content = line.slice(1);
    if (line.startsWith("-")) {
      if (added.length) flush();
      last = [{ line: oldLine++, changed: true, segments: plain(content) }];
      removed.push(last[0]);
    } else if (line.startsWith("+")) {
      last = [{ line: newLine++, changed: true, segments: plain(content) }];
      added.push(last[0]);
    } else if (line.startsWith(" ")) {
      flush();
      last = [
        { line: oldLine++, changed: false, segments: plain(content) },
        { line: newLine++, changed: false, segments: plain(content) },
      ];
      hunks.at(-1)!.rows.push({ old: last[0], new: last[1] });
    } else if (line.startsWith("\\")) {
      for (const cell of last) cell.noNewline = true;
    }
  }
  flush();
  return hunks;
}

/** Whether a row shows a line of the range. */
export function inRange(row: DiffRow, range: DiffRange | undefined): boolean {
  const line = range && row[range.side]?.line;
  return line !== undefined && line >= range!.start && line <= range!.end;
}

/**
 * Picks the rows that show a range, with surrounding context where there is room.
 *
 * @param hunks Parsed hunks.
 * @param range Lines to show; without one, the start of the first hunk is shown.
 * @param max Most rows to return.
 * @returns Consecutive rows of one hunk; empty when the diff has none of the lines.
 */
export function focusRows(hunks: DiffHunk[], range: DiffRange | undefined, max: number): DiffRow[] {
  if (!range) return hunks[0]?.rows.slice(0, max) ?? [];
  for (const { rows } of hunks) {
    const first = rows.findIndex((row) => inRange(row, range));
    if (first < 0) continue;
    const count = rows.findLastIndex((row) => inRange(row, range)) - first + 1;
    const before = Math.min(first, 3, Math.max(0, Math.floor((max - count) / 2)));
    return rows.slice(first - before, first - before + Math.min(max, before + count + 3));
  }
  return [];
}
