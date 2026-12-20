// Log line safety and format: secrets (registered values and GitHub/OpenAI token shapes) are
// redacted, multi-line text collapses to one line, long text is truncated, and lines carry a
// local HH:MM:SS timestamp and tag; gh command summaries leave out GraphQL queries and other long
// or sensitive argument values.

import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ghRunner, summarizeGhArgs } from "../src/main/github";
import { clean, elapsed, formatLogLine, log } from "../src/main/log";
import { COMMENT_OUTCOME_UNKNOWN } from "../src/shared/types";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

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

describe("ghRunner", () => {
  it.each(["", "gh: Validation Failed (HTTP 422)\nRequest details: confidential text at test/file.ts:12"])(
    "keeps private input out of a subprocess failure with %j on stderr",
    async (stderr) => {
      const input = JSON.stringify({ body: "confidential text", path: "test/file.ts", line: 12 });
      const args = ["api", "repos/o/r/pulls/7/comments", "--method=POST", "--input", "-"];
      const exit = Object.assign(new Error("internal subprocess diagnostic"), { code: 1 });
      const end = vi.fn();
      vi.mocked(execFile).mockImplementationOnce((...parameters: unknown[]) => {
        const callback = parameters.at(-1) as (
          error: ExecFileException,
          stdout: string,
          stderr: string,
        ) => void;
        queueMicrotask(() => callback(exit, "", stderr));
        return { stdin: { on: vi.fn(), end } } as unknown as ChildProcess;
      });
      const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
      const expected = stderr
        ? {
            message: "GitHub rejected the comment (HTTP 422). Check the comment and its target.",
            uncertain: false,
          }
        : { message: COMMENT_OUTCOME_UNKNOWN, uncertain: true };
      await expect(ghRunner()(args, input)).rejects.toMatchObject(expected);
      expect(execFile).toHaveBeenLastCalledWith("gh", args, expect.anything(), expect.any(Function));
      expect(end).toHaveBeenCalledWith(input);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0][1]).not.toMatch(/confidential|test\/file\.ts|internal subprocess diagnostic/);
    },
  );
});
