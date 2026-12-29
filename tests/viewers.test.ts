import { expect, it } from "vitest";
import { NO_VIEWERS, closeViewer, keepViewer, openViewer } from "../src/shared/viewers";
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

it("shows the conversation after the tab on screen closes", () => {
  const state = openViewer(NO_VIEWERS, { kind: "diff", path: "a.py" });
  expect(closeViewer(state, state.active!)).toMatchObject({ tabs: [], active: undefined });
});
