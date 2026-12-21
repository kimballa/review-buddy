import { expect, it, vi } from "vitest";
import { GhCliClient, parsePrResponse } from "../src/main/github";

const pr = { repo: "owner/repo", number: 7 };
const sha = "6d6c8e796df48459a6e7caa102906a31859967ff";

function payload(checks: unknown[]): unknown {
  return {
    data: {
      repository: {
        pullRequest: {
          url: "https://github.com/owner/repo/pull/7",
          commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: { contexts: { nodes: checks } } } }] },
        },
      },
    },
  };
}

function check(
  conclusion: string,
  runNumber: number,
  event: string,
  branch?: string,
  name = "test",
): unknown {
  return {
    __typename: "CheckRun",
    name,
    conclusion,
    status: "COMPLETED",
    checkSuite: {
      branch: branch ? { name: branch, prefix: "refs/heads/", repository: { id: "repository" } } : null,
      workflowRun: {
        url: `https://github.com/owner/repo/actions/runs/${runNumber}`,
        event,
        runNumber,
        workflow: { id: "workflow" },
      },
    },
  };
}

it("keeps both push checks when different branches run the same workflow on one commit", () => {
  const checks = [check("FAILURE", 1, "push", "release"), check("SUCCESS", 2, "push", "main")];
  expect(parsePrResponse(payload(checks), "reviewer").ci).toEqual({
    status: "failing",
    detail: "1 failing: test",
  });
});

it.each([
  { label: "the same PR", oldLinks: [7], newLinks: [7], conclusion: "CANCELLED", status: "passing" },
  { label: "different PRs", oldLinks: [6], newLinks: [7], conclusion: "CANCELLED", status: "failing" },
  { label: "no older PR link", oldLinks: [], newLinks: [7], conclusion: "CANCELLED", status: "failing" },
  {
    label: "multiple older PR links",
    oldLinks: [6, 7],
    newLinks: [7],
    conclusion: "CANCELLED",
    status: "failing",
  },
  { label: "an older failure", oldLinks: [7], newLinks: [7], conclusion: "FAILURE", status: "failing" },
])(
  "uses explicit PR links to resolve cancellations ($label)",
  async ({ oldLinks, newLinks, conclusion, status }) => {
    const response = payload([
      check(conclusion, 1, "pull_request", "feature"),
      check("SUCCESS", 2, "pull_request", "feature"),
    ]);
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "graphql") return JSON.stringify(response);
      expect(args[1]).toBe(`repos/owner/repo/actions/runs?head_sha=${sha}&per_page=100`);
      return JSON.stringify({
        workflow_runs: [oldLinks, newLinks].map((links, index) => ({
          html_url: `https://github.com/owner/repo/actions/runs/${index + 1}`,
          event: "pull_request",
          head_branch: "feature",
          head_repository: { node_id: "repository" },
          pull_requests: links.map((id) => ({ id })),
        })),
      });
    });
    expect((await new GhCliClient(run).fetchPr(pr, "reviewer")).ci.status).toBe(status);
    expect(run).toHaveBeenCalledTimes(2);
  },
);

it.each([
  { oldConclusion: "cancelled", newPr: 7, expected: { status: "passing", detail: "All 2 checks passed" } },
  {
    oldConclusion: "failure",
    newPr: 7,
    expected: { status: "failing", detail: "2 failing: Backend (${{ matrix.suite }}), verify" },
  },
  {
    oldConclusion: "cancelled",
    newPr: 8,
    expected: { status: "failing", detail: "2 failing: Backend (${{ matrix.suite }}), verify" },
  },
])(
  "only supersedes a cancelled workflow with a newer run for the same PR ($oldConclusion, PR $newPr)",
  async ({ oldConclusion, newPr, expected }) => {
    const response = payload([
      check("CANCELLED", 1, "pull_request", "feature", "Backend (${{ matrix.suite }})"),
      check("FAILURE", 1, "pull_request", "feature", "verify"),
      check("SUCCESS", 2, "pull_request", "feature", "Backend (tests)"),
      check("SUCCESS", 2, "pull_request", "feature", "verify"),
    ]);
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "graphql") return JSON.stringify(response);
      return JSON.stringify({
        workflow_runs: [
          { number: 1, pr: 7, conclusion: oldConclusion },
          { number: 2, pr: newPr, conclusion: "success" },
        ].map(({ number, pr, conclusion }) => ({
          html_url: `https://github.com/owner/repo/actions/runs/${number}`,
          event: "pull_request",
          conclusion,
          pull_requests: [{ id: pr }],
        })),
      });
    });
    expect((await new GhCliClient(run).fetchPr(pr, "reviewer")).ci).toEqual(expected);
  },
);

it.each([false, true])(
  "resolves repeated workflows with different job names (lookup fails: %s)",
  async (fails) => {
    const response = payload([
      check("FAILURE", 1, "pull_request", "feature", "old gate"),
      check("SUCCESS", 2, "pull_request", "feature", "replacement gate"),
    ]);
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "graphql") return JSON.stringify(response);
      if (fails) throw new Error("Actions temporarily unavailable");
      return JSON.stringify({
        workflow_runs: ["cancelled", "success"].map((conclusion, index) => ({
          html_url: `https://github.com/owner/repo/actions/runs/${index + 1}`,
          event: "pull_request",
          conclusion,
          pull_requests: [{ id: 7 }],
        })),
      });
    });
    expect((await new GhCliClient(run).fetchPr(pr, "reviewer")).ci).toEqual(
      fails
        ? { status: "failing", detail: "1 failing: old gate" }
        : { status: "passing", detail: "All 1 checks passed" },
    );
    expect(run).toHaveBeenCalledTimes(2);
  },
);

it("uses the real commit rollup from uv after a failed job was rerun successfully", () => {
  // Run 50427295186: job 155595538859 failed in attempt 1. GraphQL returns the successful
  // replacement job 155598422303 in the commit rollup for the same check suite.
  const checks = [
    {
      __typename: "CheckRun",
      id: "CR_kwDOKbIFZc8AAAAkOmOBHw",
      name: "all required jobs passed",
      conclusion: "SUCCESS",
      status: "COMPLETED",
      detailsUrl: "https://github.com/astral-sh/uv/actions/runs/50427295186/job/155598422303",
      checkSuite: {
        id: "CS_kwDOKbIFZc8AAAAfusbw5Q",
        branch: null,
        workflowRun: {
          url: "https://github.com/astral-sh/uv/actions/runs/50427295186",
          event: "pull_request",
          runNumber: 57721,
          runAttempt: 2,
          workflow: { id: "W_kwDOKbIFZc4E8KoU" },
        },
      },
    },
  ];
  expect(parsePrResponse(payload(checks), "reviewer").ci).toEqual({
    status: "passing",
    detail: "All 1 checks passed",
  });
});
