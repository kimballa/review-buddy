// Log line safety and format: secrets (registered values and GitHub/OpenAI token shapes) are
// redacted, multi-line text collapses to one line, long text is truncated, and lines carry a
// local HH:MM:SS timestamp and tag; gh command summaries leave out GraphQL queries and other long
// or sensitive argument values.

import { describe, expect, it } from "vitest";
import { summarizeGhArgs } from "../src/main/github";
import { clean, elapsed, formatLogLine } from "../src/main/log";

describe("clean", () => {
  it("redacts registered secrets and token-shaped strings", () => {
    expect(clean("token=hunter2-secret ok", 240, ["hunter2-secret"])).toBe("token=*** ok");
    expect(clean(`GH_TOKEN ghp_${"a".repeat(36)} and github_pat_${"B".repeat(30)}`, 240, [])).toBe(
      "GH_TOKEN *** and ***",
    );
  });

  it("collapses whitespace and truncates long text", () => {
    expect(clean("line one\n\n  line two", 240, [])).toBe("line one line two");
    const long: string = clean("x".repeat(300), 20, []);
    expect(long).toHaveLength(20);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("formatLogLine", () => {
  it("prefixes a zero-padded local time and the tag", () => {
    expect(formatLogLine("agent", "o/r#7 turn started", new Date(2026, 0, 2, 3, 4, 5))).toBe(
      "03:04:05 [agent] o/r#7 turn started",
    );
  });
});

describe("elapsed", () => {
  it("uses milliseconds under a second and tenths of seconds above", () => {
    expect(elapsed(0, 840)).toBe("840ms");
    expect(elapsed(0, 12_345)).toBe("12.3s");
  });
});

describe("summarizeGhArgs", () => {
  it("keeps positionals, --repo, and the PR fields but drops queries, headers, and jq", () => {
    expect(
      summarizeGhArgs([
        "api",
        "graphql",
        "-f",
        "query=query { long }",
        "-f",
        "owner=o",
        "-f",
        "name=r",
        "-F",
        "number=7",
      ]),
    ).toBe("api graphql owner=o name=r number=7");
    expect(summarizeGhArgs(["pr", "diff", "7", "--repo", "o/r"])).toBe("pr diff 7 --repo o/r");
    expect(summarizeGhArgs(["api", "-H", "Accept: x", "repos/o/r/compare/a...b", "--jq", ".x"])).toBe(
      "api repos/o/r/compare/a...b",
    );
  });
});
