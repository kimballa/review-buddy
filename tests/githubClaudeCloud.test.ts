// The adapter for Claude Code cloud: REST only, giving the same snapshots as the GraphQL query.

import { describe, expect, it, vi } from "vitest";
import { GitHubClaudeCloud } from "../src/main/githubClaudeCloud";

const ref = { repo: "owner/repo", number: 7 };
const pull = "repos/owner/repo/pulls/7";

const pr = {
  title: "Add a thing",
  html_url: "https://github.com/owner/repo/pull/7",
  state: "open",
  draft: false,
  merged_at: null,
  additions: 5,
  deletions: 2,
  changed_files: 1,
  body: null,
  user: { login: "dependabot[bot]" },
  head: { sha: "head" },
  base: { sha: "base" },
  comments: 2,
};

/** Answers each endpoint from `overrides` or these defaults, and rejects anything else. */
function stub(overrides: Record<string, unknown> = {}) {
  const checks = (sha: string): Record<string, unknown> => ({
    [`repos/owner/repo/commits/${sha}/check-runs?per_page=100`]: { check_runs: [] },
    [`repos/owner/repo/commits/${sha}/status?per_page=100`]: { statuses: [] },
    [`repos/owner/repo/actions/runs?head_sha=${sha}&per_page=100`]: { workflow_runs: [] },
  });
  const responses: Record<string, unknown> = {
    [pull]: pr,
    [`${pull}/ccr/review_threads?per_page=100`]: [],
    "repos/owner/repo/commits/head": { author: null, commit: { author: { name: "Ada" } } },
    ...checks("head"),
    ...checks("old"),
    ...overrides,
  };
  return vi.fn(async (args: string[]) => {
    const endpoint = args.find((arg) => arg.startsWith("repos/")) ?? "";
    const response = responses[endpoint];
    if (response instanceof Error) throw response;
    if (response === undefined) throw new Error(`unexpected gh ${args.join(" ")}`);
    return JSON.stringify(response);
  });
}

const fetch = (run: ReturnType<typeof stub>, previous?: string) =>
  new GitHubClaudeCloud(run).fetchPr(ref, "reviewer", previous);

describe("GitHubClaudeCloud", () => {
  it("reads a PR without GraphQL", async () => {
    const run = stub();
    await expect(fetch(run)).resolves.toMatchObject({
      title: "Add a thing",
      author: "dependabot",
      state: "open",
      headSha: "head",
      baseSha: "base",
      headAuthor: "Ada",
      ci: { status: "none" },
      previousHeadCi: null,
      commentCount: 2,
      body: "",
    });
    expect(run.mock.calls.every(([args]) => args[1] !== "graphql")).toBe(true);
  });

  it.each([
    [{ draft: true }, "draft"],
    [{ state: "closed" }, "closed"],
    [{ state: "closed", merged_at: "2026-01-01T00:00:00Z" }, "merged"],
  ])("maps %o to %s", async (fields, state) => {
    await expect(fetch(stub({ [pull]: { ...pr, ...fields } }))).resolves.toMatchObject({ state });
  });

  it("rolls up check runs and commit statuses", async () => {
    const run = stub({
      "repos/owner/repo/commits/head/check-runs?per_page=100": {
        check_runs: [{ name: "lint", status: "completed", conclusion: "failure", check_suite: { id: 1 } }],
      },
      "repos/owner/repo/commits/head/status?per_page=100": {
        statuses: [{ context: "deploy", state: "success" }],
      },
    });
    await expect(fetch(run)).resolves.toMatchObject({
      ci: { status: "failing", detail: "1 failing: lint" },
    });
  });

  it("drops a superseded workflow run of the same PR", async () => {
    const check = (suite: number, conclusion: string) => ({
      name: "test",
      status: "completed",
      conclusion,
      check_suite: { id: suite },
    });
    const workflow = (suite: number) => ({
      check_suite_id: suite,
      html_url: `https://github.com/owner/repo/actions/runs/${suite}`,
      workflow_id: 3,
      event: "pull_request",
      run_number: suite,
      conclusion: suite === 1 ? "cancelled" : "success",
      pull_requests: [{ id: 70 }],
    });
    const run = stub({
      "repos/owner/repo/commits/head/check-runs?per_page=100": {
        check_runs: [check(1, "cancelled"), check(2, "success")],
      },
      "repos/owner/repo/actions/runs?head_sha=head&per_page=100": {
        workflow_runs: [workflow(1), workflow(2)],
      },
    });
    await expect(fetch(run)).resolves.toMatchObject({ ci: { status: "passing" } });
  });

  it("counts the reviewer's threads and reads their comments", async () => {
    const run = stub({
      [`${pull}/ccr/review_threads?per_page=100`]: [
        { resolved: false, outdated: false, path: "a.ts", line: 4, comment_ids: [12, 11] },
        { resolved: true, outdated: true, path: "b.ts", line: null, comment_ids: [13] },
        { resolved: false, outdated: false, path: "c.ts", line: 1, comment_ids: [14] },
      ],
      [`${pull}/comments?per_page=100&page=1`]: [
        { id: 11, user: { login: "Reviewer" }, body: "Why?" },
        { id: 12, user: { login: "author" }, body: "Because." },
        { id: 13, user: { login: "reviewer" }, body: "Fixed?" },
        { id: 14, user: { login: "someone" }, body: "Nit." },
      ],
    });
    const snapshot = await fetch(run);
    expect(snapshot).toMatchObject({
      reviewerThreads: 2,
      reviewerThreadsUnresolved: 1,
      commentCount: 6,
    });
    expect(snapshot.reviewerThreadDetails[0]).toEqual({
      path: "a.ts",
      line: 4,
      isResolved: false,
      isOutdated: false,
      comments: [
        { author: "Reviewer", body: "Why?" },
        { author: "author", body: "Because." },
      ],
    });
  });

  it("fails on a thread list it cannot read", async () => {
    const run = stub({ [`${pull}/ccr/review_threads?per_page=100`]: [{ isResolved: false }] });
    await expect(fetch(run)).rejects.toThrow("unknown format");
  });

  it("reports a previous head that GitHub no longer has as unknown", async () => {
    const gone = new Error("gh api failed: gh: No commit found for SHA: old (HTTP 422)");
    const run = stub({ "repos/owner/repo/commits/old/check-runs?per_page=100": gone });
    await expect(fetch(run, "old")).resolves.toMatchObject({ previousHeadCi: null });
  });

  it("does not take other failures on the previous head for a missing commit", async () => {
    const down = new Error("gh api failed: gh: Server Error (HTTP 502)");
    const run = stub({ "repos/owner/repo/commits/old/check-runs?per_page=100": down });
    await expect(fetch(run, "old")).rejects.toThrow("502");
  });

  it("asks for the diff and each page of files over REST", async () => {
    const files = `${pull}/files?per_page=100`;
    const file = JSON.stringify({ filename: "a.ts", status: "modified" });
    const run = vi.fn(async (args: string[]) => {
      if (args.includes(`${files}&page=1`)) return Array(100).fill(file).join("\n");
      if (args.includes(`${files}&page=2`)) return file;
      if (args.includes("Accept: application/vnd.github.diff")) return "diff --git";
      return "head\n";
    });
    const github = new GitHubClaudeCloud(run);
    await expect(github.fetchDiff(ref)).resolves.toBe("diff --git");
    await expect(github.fetchChangedFiles(ref, "head")).resolves.toHaveLength(101);
    expect(run.mock.calls.some(([args]) => args.includes("--paginate") || args[0] === "pr")).toBe(false);
  });

  it("checks sign-in with a request instead of gh auth status", async () => {
    const run = vi.fn(async () => "");
    await expect(new GitHubClaudeCloud(run).authStatus()).resolves.toMatchObject({ problem: "none" });
    expect(run).toHaveBeenCalledWith(
      ["api", "user", "--silent", "--hostname", "github.com"],
      undefined,
      undefined,
    );
  });
});
