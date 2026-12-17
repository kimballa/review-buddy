// Prompt size bounds: the review-threads section and oversized patches are truncated with a note,
// and the truncated-patch advice only suggests `gh` when the agent has network access.

import { describe, expect, it } from "vitest";
import type { ReviewThread } from "../src/main/github";
import { firstLookPrompt, formatThreads, MAX_PATCH_CHARS, MAX_THREADS_CHARS } from "../src/main/skills";
import type { PromptContext } from "../src/main/skills";

const context: PromptContext = {
  reviewer: "reviewer",
  prKey: "o/r#1",
  prUrl: "https://github.com/o/r/pull/1",
  title: "t",
  personalCodePaths: [],
  workingDirectory: "",
  networkAccess: false,
};

describe("prompt bounds", () => {
  it("lists thread location and state, and omits threads past the size cap", () => {
    const thread: ReviewThread = {
      path: "a.py",
      line: null,
      isResolved: true,
      isOutdated: true,
      comments: [{ author: "reviewer", body: "x".repeat(2_000) }],
    };
    const text: string = formatThreads(Array.from({ length: 40 }, () => thread));
    expect(text).toContain("`a.py` (resolved, outdated)");
    expect(text.length).toBeLessThan(MAX_THREADS_CHARS + 200);
    expect(text).toMatch(/\d+ more threads omitted/);
  });

  it("suggests gh for truncated patches only when network access is on", () => {
    const patch: string = "+".repeat(MAX_PATCH_CHARS + 10);
    const details = { body: "", threads: [] };
    expect(firstLookPrompt(context, patch, details)).toContain("base your judgment on the portion shown");
    expect(firstLookPrompt({ ...context, networkAccess: true }, patch, details)).toContain("use gh pr diff");
  });
});
