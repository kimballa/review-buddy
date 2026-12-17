// Section rules: closed/merged PRs always land in Done, Done is not polled, and moves work within
// a section, across sections (including backwards), and clamp out-of-range indices; drop slots map
// to the index the move commits to.

import { describe, expect, it } from "vitest";
import { dropIndex, emptyOrder, isPolledSection, moveInOrder, sectionForState } from "../src/shared/sections";
import type { SectionOrder } from "../src/shared/sections";

describe("sectionForState", () => {
  it("moves closed and merged PRs to Done from any section", () => {
    expect(sectionForState("needsReview", "merged")).toBe("done");
    expect(sectionForState("quickGlance", "closed")).toBe("done");
  });

  it("leaves open and draft PRs where they are", () => {
    expect(sectionForState("waitingOnAuthor", "open")).toBe("waitingOnAuthor");
    expect(sectionForState("untriaged", "draft")).toBe("untriaged");
  });

  it("stops polling only Done", () => {
    expect(isPolledSection("done")).toBe(false);
    expect(isPolledSection("waitingOnAuthor")).toBe(true);
  });
});

describe("moveInOrder", () => {
  const order: SectionOrder = { ...emptyOrder(), untriaged: ["a", "b", "c"], done: ["z"] };

  it("reorders within a section", () => {
    expect(moveInOrder(order, "a", "untriaged", 2).untriaged).toEqual(["b", "c", "a"]);
  });

  it("moves backwards from Done into an earlier section and clamps the index", () => {
    const next: SectionOrder = moveInOrder(order, "z", "untriaged", 99);
    expect(next.untriaged).toEqual(["a", "b", "c", "z"]);
    expect(next.done).toEqual([]);
    expect(order.done).toEqual(["z"]);
  });
});

describe("dropIndex", () => {
  it("shifts later slots in the same section to account for removing the dragged PR", () => {
    // ["a", "b", "c"]: dropping "a" at the end (slot 3) commits index 2, matching moveInOrder.
    expect(dropIndex("untriaged", 0, "untriaged", 3)).toBe(2);
    expect(dropIndex("untriaged", 2, "untriaged", 0)).toBe(0);
  });

  it("reports no move for the slots directly before and after the dragged PR", () => {
    expect(dropIndex("untriaged", 1, "untriaged", 1)).toBeUndefined();
    expect(dropIndex("untriaged", 1, "untriaged", 2)).toBeUndefined();
  });

  it("uses the slot unchanged across sections, including an empty section", () => {
    expect(dropIndex("done", 0, "untriaged", 3)).toBe(3);
    expect(dropIndex("untriaged", 0, "quickGlance", 0)).toBe(0);
  });
});
