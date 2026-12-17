// Store persistence: drag-and-drop moves renumber positions contiguously and survive reopening the
// database file; conversation messages keep insertion order; user tags are trimmed, length-limited,
// case-insensitively unique (including against the agent's tag), ordered, and removable.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/main/store";

const dirs: string[] = [];

function tempDb(): string {
  const dir: string = mkdtempSync(join(tmpdir(), "rb-store-"));
  dirs.push(dir);
  return join(dir, "state.sqlite");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function add(store: Store, number: number): string {
  return store.insertPr({
    repo: "o/r",
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    author: "a",
    state: "open",
  }).key;
}

describe("Store ordering", () => {
  it("persists reorders across sections after reopening", () => {
    const file: string = tempDb();
    const store: Store = new Store(file);
    const [a, b, c] = [add(store, 1), add(store, 2), add(store, 3)];
    store.movePr(c, "untriaged", 0);
    store.movePr(a, "needsReview", 0);
    store.movePr(b, "needsReview", 0);
    store.close();

    const reopened: Store = new Store(file);
    const order = reopened.readOrder();
    expect(order.untriaged).toEqual([c]);
    expect(order.needsReview).toEqual([b, a]);
    expect(reopened.listPrs().map((pr) => [pr.key, pr.section, pr.position])).toEqual([
      [c, "untriaged", 0],
      [b, "needsReview", 0],
      [a, "needsReview", 1],
    ]);
    reopened.close();
  });

  it("appends new PRs to the end of Untriaged and keeps messages in order", () => {
    const store: Store = new Store(":memory:");
    const a: string = add(store, 1);
    const b: string = add(store, 2);
    expect(store.readOrder().untriaged).toEqual([a, b]);
    store.addMessage(a, "activity", "first");
    store.addMessage(a, "agent", "second");
    expect(store.listMessages(a).map((message) => message.body)).toEqual(["first", "second"]);
    store.close();
  });
});

describe("Store user tags", () => {
  it("adds trimmed tags in order and rejects empty, over-long, and duplicate tags", () => {
    const store: Store = new Store(":memory:");
    const key: string = add(store, 1);
    store.updatePr(key, { triageTag: "Complex" });
    expect(store.addUserTag(key, "  perf ")).toEqual({ ok: true, tag: "perf" });
    expect(store.addUserTag(key, "Security")).toMatchObject({ ok: true });
    expect(store.addUserTag(key, "   ")).toMatchObject({ ok: false });
    expect(store.addUserTag(key, "x".repeat(33))).toMatchObject({ ok: false });
    expect(store.addUserTag(key, "PERF")).toMatchObject({ ok: false });
    expect(store.addUserTag(key, "complex")).toMatchObject({ ok: false });
    expect(store.addUserTag("o/r#99", "perf")).toMatchObject({ ok: false });
    expect(store.getPr(key)?.userTags).toEqual(["perf", "Security"]);
    expect(store.listPrs()[0].userTags).toEqual(["perf", "Security"]);
  });

  it("removes a tag case-insensitively and ignores unknown tags", () => {
    const store: Store = new Store(":memory:");
    const key: string = add(store, 1);
    store.addUserTag(key, "perf");
    store.removeUserTag(key, "missing");
    store.removeUserTag(key, "PERF");
    expect(store.getPr(key)?.userTags).toEqual([]);
  });
});
