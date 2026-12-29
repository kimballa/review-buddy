// Code-reference links: `path`, `path:N`, `path:N-M`, and `path#LN` forms are found in text (not inside
// URLs); paths resolve to a PR file exactly or by unique suffix; lines inside a hunk link to the PR
// Files view by the SHA-256 path anchor, other lines to the blob at head; ambiguous, unknown, and
// deleted files stay unlinked; and the markdown plugin never links inside fenced code.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { describe, expect, it } from "vitest";
import { findCodeRefs, hunkRanges, locateFile, resolveCodeRef } from "../src/shared/codeRefs";
import type { CodeRef, PrFileIndex } from "../src/shared/codeRefs";
import { diffAnchor } from "../src/core/github";
import { remarkCodeRefs } from "../src/shared/remarkCodeRefs";
import { parseFileUrl, resolveFileRef } from "../src/shared/viewers";

const ANCHOR: string = "diff-552a6400d70e70b3add52c1eae6e2cde3db3b4156f57acf8e23ec469e921fb50";

const index: PrFileIndex = {
  repo: "o/r",
  number: 7,
  headSha: "abc123",
  paths: ["src/service.py", "a/util.ts", "b/util.ts", "docs/guide.md", "util.ts"],
  checkout: "/home/me/r",
  files: [
    { path: "src/service.py", anchor: ANCHOR, removed: false, hunks: [{ start: 30, end: 53 }] },
    { path: "a/util.ts", anchor: "diff-a", removed: false, hunks: [] },
    { path: "b/util.ts", anchor: "diff-b", removed: false, hunks: [] },
    { path: "old.py", anchor: "diff-old", removed: true, hunks: [] },
  ],
};

function ref(text: string): CodeRef {
  const [found] = findCodeRefs(text);
  if (!found) throw new Error(`no reference in ${text}`);
  return found;
}

describe("findCodeRefs", () => {
  it("finds line, range, and #L forms in prose", () => {
    const refs: CodeRef[] = findCodeRefs("see service.py:38, src/foo/bar.ts:120-135 and path/x.py#L5-L9.");
    expect(refs.map((r) => [r.path, r.line, r.endLine])).toEqual([
      ["service.py", 38, undefined],
      ["src/foo/bar.ts", 120, 135],
      ["path/x.py", 5, 9],
    ]);
  });

  it("finds a bare file name without a line", () => {
    expect(findCodeRefs("edit service.py.").map((r) => [r.text, r.line])).toEqual([
      ["service.py", undefined],
    ]);
  });

  it("ignores references inside URLs", () => {
    expect(findCodeRefs("https://example.com/a/service.py:38")).toEqual([]);
  });
});

describe("hunkRanges", () => {
  it("reads new-side ranges and skips empty hunks", () => {
    expect(hunkRanges("@@ -1,2 +1,3 @@ x\n+a\n@@ -9 +10 @@\n@@ -20,4 +21,0 @@\n")).toEqual([
      { start: 1, end: 3 },
      { start: 10, end: 10 },
    ]);
  });
});

describe("resolveCodeRef", () => {
  it("links a line inside a hunk to the PR Files view by the path's SHA-256 anchor", () => {
    expect(diffAnchor("src/service.py")).toBe(ANCHOR);
    expect(resolveCodeRef(ref("service.py:38"), index)).toEqual({
      url: `https://github.com/o/r/pull/7/files#${ANCHOR}R38`,
      label: "Open service.py line 38 on GitHub",
    });
  });

  it("links a reference without a line to the file's diff", () => {
    expect(resolveCodeRef(ref("service.py"), index)).toEqual({
      url: `https://github.com/o/r/pull/7/files#${ANCHOR}`,
      label: "Open service.py on GitHub",
    });
  });

  it("keeps a range end only when it is inside the same hunk", () => {
    expect(resolveCodeRef(ref("src/service.py:40-45"), index)?.url).toMatch(/R40-R45$/);
    expect(resolveCodeRef(ref("src/service.py:50-60"), index)?.url).toMatch(/R50$/);
  });

  it("links lines outside every hunk to the blob at head", () => {
    expect(resolveCodeRef(ref("service.py#L5-L7"), index)?.url).toBe(
      "https://github.com/o/r/blob/abc123/src/service.py#L5-L7",
    );
    expect(resolveCodeRef(ref("a/util.ts:3"), index)?.url).toBe(
      "https://github.com/o/r/blob/abc123/a/util.ts#L3",
    );
  });

  it("leaves ambiguous suffixes, unknown files, and deleted files unlinked", () => {
    expect(resolveCodeRef(ref("util.ts:3"), index)).toBeUndefined();
    expect(resolveCodeRef(ref("other.py:3"), index)).toBeUndefined();
    expect(resolveCodeRef(ref("old.py:3"), index)).toBeUndefined();
  });
});

describe("locateFile", () => {
  it.each([
    ["service.py", "src/service.py"],
    ["docs/guide.md", "docs/guide.md"],
    ["/home/me/r/docs/guide.md", "docs/guide.md"],
    ["util.ts", "util.ts"],
    ["guide.md", undefined],
    ["old.py", undefined],
    ["/etc/guide.md", undefined],
  ])("resolves %s to %s", (path, expected) => {
    expect(locateFile(path, index)).toBe(expected);
  });
});

describe("file links", () => {
  it("opens the file at the referenced lines from prose, code and link targets", () => {
    const plugin = remarkCodeRefs((found) => resolveFileRef(found, index));
    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        { remarkPlugins: [plugin as never], urlTransform: (url: string) => url },
        "See /home/me/r/src/service.py:38-40, `docs/guide.md` and [this](src/service.py:5), not [that](https://x.co/service.py).",
      ),
    );
    const urls = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(urls.map((url) => parseFileUrl(url) ?? url)).toEqual([
      { kind: "file", path: "src/service.py", range: { start: 38, end: 40, side: "new" } },
      { kind: "file", path: "docs/guide.md" },
      { kind: "file", path: "src/service.py", range: { start: 5, end: 5, side: "new" } },
      "https://x.co/service.py",
    ]);
  });
});

describe("remarkCodeRefs", () => {
  function render(markdown: string): string {
    const plugin = remarkCodeRefs((found) => resolveCodeRef(found, index));
    return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [plugin as never] }, markdown));
  }

  it("links references in prose and whole inline code spans", () => {
    const html: string = render("Prose service.py:38 and `service.py:40`.");
    expect(html.match(/class="code-ref"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Open service.py line 40 on GitHub"');
  });

  it("does not link inside fenced code blocks", () => {
    expect(render("```\nservice.py:38\n```")).not.toContain("<a");
  });
});
