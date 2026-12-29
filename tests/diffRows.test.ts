import { describe, expect, it } from "vitest";
import { focusRows, markWhitespace, parseHunks } from "../src/shared/diffRows";
import type { DiffCell } from "../src/shared/diffRows";

const text = (cell?: DiffCell): string | undefined => cell?.segments.map((part) => part.text).join("");
const marked = (cell?: DiffCell): string[] | undefined =>
  cell?.segments.filter((part) => part.mark).map((part) => part.text);

describe("parseHunks", () => {
  it("puts removed lines beside the added lines that replace them", () => {
    const [first, second] = parseHunks(
      "@@ -10,4 +10,3 @@ class A:\n keep\n-one\n-two\n+uno\n keep\n@@ -30 +29,2 @@\n+new\n last",
    );
    expect(first.header).toBe("@@ -10,4 +10,3 @@ class A:");
    expect(first.rows.map((row) => [row.old?.line, text(row.old), row.new?.line, text(row.new)])).toEqual([
      [10, "keep", 10, "keep"],
      [11, "one", 11, "uno"],
      [12, "two", undefined, undefined],
      [13, "keep", 12, "keep"],
    ]);
    expect(second.rows.map((row) => [row.old?.line, row.new?.line])).toEqual([
      [undefined, 29],
      [30, 30],
    ]);
  });

  it("marks only the whitespace that changed within a line", () => {
    const [{ rows }] = markWhitespace(
      parseHunks("@@ -1,2 +1,2 @@\n-  f(a,b)\n-x = 1  \n+    f(a, b)\n+x = 1"),
    );
    expect(rows.map((row) => [marked(row.old), marked(row.new)])).toEqual([
      [[], ["  ", " "]],
      [["  "], []],
    ]);
  });

  it("does not compare unrelated lines, but marks trailing whitespace on them", () => {
    const [{ rows }] = markWhitespace(
      parseHunks("@@ -1 +1,2 @@\n-import os from path\n+def g(x, y): \n+done\r"),
    );
    expect(marked(rows[0].old)).toEqual([]);
    expect(marked(rows[0].new)).toEqual([" "]);
    expect(marked(rows[1].new)).toEqual([]);
  });

  it("stops comparing lines once a large rewrite has used up the work limit", () => {
    const line = "a b ".repeat(200);
    const side = (sign: string, text: string): string => (sign + text + "\n").repeat(100);
    const [{ rows }] = markWhitespace(
      parseHunks("@@ -1,100 +1,100 @@\n" + side("-", line + "c") + side("+", line + " c")),
    );
    expect(marked(rows[0].new)).toEqual([" "]);
    expect(marked(rows.at(-1)!.new)).toEqual([]);
    expect(text(rows.at(-1)!.new)).toBe(line + " c");
  });

  it("reads lines that look like file headers, and the missing-newline note", () => {
    const [{ rows }] = parseHunks("@@ -1 +1 @@\n--- old\n\\ No newline at end of file\n+++ new");
    expect([text(rows[0].old), text(rows[0].new)]).toEqual(["-- old", "++ new"]);
    expect([rows[0].old?.noNewline, rows[0].new?.noNewline]).toEqual([true, undefined]);
  });
});

describe("focusRows", () => {
  const hunks = parseHunks(
    "@@ -0,0 +1,40 @@\n" + Array.from({ length: 40 }, (_, index) => `+line ${index + 1}`).join("\n"),
  );
  const shown = (start: number, end: number): Array<number | undefined> => {
    const rows = focusRows(hunks, { start, end, side: "new" }, 15);
    return [rows[0]?.new?.line, rows.at(-1)?.new?.line];
  };

  it("adds context around a short range and never exceeds the limit", () => {
    expect(shown(20, 21)).toEqual([17, 24]);
    expect(shown(1, 1)).toEqual([1, 4]);
    expect(shown(10, 22)).toEqual([9, 23]);
    expect(shown(5, 35)).toEqual([5, 19]);
  });

  it("shows nothing when the diff lacks the range", () => {
    expect(shown(50, 51)).toEqual([undefined, undefined]);
    expect(focusRows(hunks, { start: 3, end: 3, side: "old" }, 15)).toEqual([]);
  });
});
