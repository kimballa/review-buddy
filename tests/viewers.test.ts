import { expect, it } from "vitest";
import {
  NO_VIEWERS,
  closeViewer,
  comparePaths,
  findSection,
  keepViewer,
  linesMoved,
  openViewer,
  resolveDocumentLink,
} from "../src/shared/viewers";
import type { ViewerTabs } from "../src/shared/viewers";

const shown = ({ tabs }: ViewerTabs): string[] =>
  tabs.map(({ kind, path, preview }) => `${kind} ${path}${preview ? " (preview)" : ""}`);

it("replaces the preview tab until it is kept", () => {
  let state = openViewer(NO_VIEWERS, { kind: "diff", path: "a.py" });
  state = openViewer(state, { kind: "file", path: "a.py" });
  expect(shown(state)).toEqual(["file a.py (preview)"]);
  state = keepViewer(state, state.active!);
  state = openViewer(state, { kind: "diff", path: "b.py" });
  state = openViewer(state, { kind: "diff", path: "c.py" });
  expect(shown(state)).toEqual(["file a.py", "diff c.py (preview)"]);
});

it("returns to a tab that already shows the target, with the new lines", () => {
  let state = openViewer(NO_VIEWERS, { kind: "diff", path: "a.py" });
  const kept = state.active!;
  state = openViewer(keepViewer(state, kept), { kind: "diff", path: "b.py" });
  const range = { start: 4, end: 6, side: "new" as const };
  state = openViewer(state, { kind: "diff", path: "a.py", range });
  expect(state.active).toBe(kept);
  expect(state.tabs[0]).toMatchObject({ range, preview: false });
  expect(shown(state)).toEqual(["diff a.py", "diff b.py (preview)"]);
});

it("opens a permanent tab beside the preview, or makes the target's preview permanent", () => {
  let state = openViewer(NO_VIEWERS, { kind: "diff", path: "a.py" });
  state = openViewer(state, { kind: "file", path: "a.py" }, false);
  expect(shown(state)).toEqual(["diff a.py (preview)", "file a.py"]);
  state = openViewer(state, { kind: "diff", path: "a.py" }, false);
  expect(shown(state)).toEqual(["diff a.py", "file a.py"]);
});

it("reuses one preview tab for the diffs opened from the list of changed files", () => {
  const files = { kind: "files", path: "" } as const;
  let state = openViewer(NO_VIEWERS, files, false);
  const list = state.active;
  state = openViewer(state, { kind: "diff", path: "a.py" });
  state = openViewer(state, files, false);
  expect(state.active).toBe(list);
  state = openViewer(state, { kind: "diff", path: "b.py" });
  expect(shown(state)).toEqual(["files ", "diff b.py (preview)"]);
});

it("orders paths with directories before files at each level", () => {
  const ordered = [
    "docs/zanzibar/meep",
    "docs/bar",
    "docs/foo",
    // A PR can replace a file with a directory of the same name.
    "pkg/index.ts",
    "src/a/z.ts",
    "src/b/a.ts",
    "src/B.ts",
    "src/a.ts",
    "APPLE.md",
    "banana.md",
    "pkg",
  ];
  expect(ordered.toReversed().sort(comparePaths)).toEqual(ordered);
});

it("shows the conversation after the tab on screen closes", () => {
  const state = openViewer(NO_VIEWERS, { kind: "diff", path: "a.py" });
  expect(closeViewer(state, state.active!)).toMatchObject({ tabs: [], active: undefined });
});

it("trusts an agent's lines only for the comparison it read", () => {
  const current = { headSha: "b", baseSha: "main1" };
  const moved = (side: "old" | "new", reviewed?: { head: string; base: string }): boolean =>
    linesMoved({ kind: "diff", path: "a.py", range: { start: 1, end: 2, side }, reviewed }, current);
  expect(moved("new", { head: "b", base: "main1" })).toBe(false);
  expect(moved("new", { head: "a", base: "main1" })).toBe(true);
  // The old side of an increment is the previous head, not the PR's base.
  expect(moved("new", { head: "b", base: "a" })).toBe(false);
  expect(moved("old", { head: "b", base: "a" })).toBe(true);
  expect(moved("old", { head: "b", base: "main1" })).toBe(false);
  expect(moved("new")).toBe(true);
  expect(linesMoved({ kind: "diff", path: "a.py" }, current)).toBe(false);
});

it("resolves links in a repository document", () => {
  const resolve = (href: string) => resolveDocumentLink(href, "docs/my guide.md");
  expect(resolve("../src/a%20b.py#L3-L9")).toEqual({
    path: "src/a b.py",
    range: { start: 3, end: 9, side: "new" },
  });
  expect(resolve("/README.md")).toEqual({ path: "README.md" });
  expect(resolve("#set-up")).toEqual({ path: "docs/my guide.md", section: "set-up" });
  expect(resolve("https://example.com/a.md")).toBeUndefined();
  expect(resolve("mailto:a@example.com")).toBeUndefined();
});

it("finds sections by the names GitHub gives them", () => {
  const headings = ["Set up", "What's `new`?", "Set up"];
  expect(["set-up", "whats-new", "set-up-1", "gone"].map((name) => findSection(name, headings))).toEqual([
    0, 1, 2, -1,
  ]);
});
