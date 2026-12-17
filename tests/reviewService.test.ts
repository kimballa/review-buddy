// ReviewService with a stubbed `gh` and the fake agent: adding a PR runs a first look that
// reclassifies it and records proposals; a new head commit triggers a follow-up over exactly the
// unreviewed range; merged PRs move to Done and stop being polled; after a restart, an unreviewed
// head gets exactly one catch-up turn; overlapping polls of one PR share a single fetch; prompts
// carry the PR description and the reviewer's thread text; a range containing a merge commit falls
// back to the whole-PR patch with a note; duplicate detection ignores repository case; polls
// record the last completed CI result and keep it while a new run is in progress, including a run
// that finished on the previous head before a push; a signed-out gh raises the auth banner once
// per episode (background polls keep a dismissed banner hidden, a Sync shows it again), a
// successful call clears it, and Check again clears it and polls once gh is signed in.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentConversation, AgentReply, ReviewAgent } from "../src/main/agents/agent";
import { FakeAgent } from "../src/main/agents/fakeAgent";
import { ConfigFile, defaultConfig } from "../src/main/config";
import { GhCliClient } from "../src/main/github";
import { ReviewService } from "../src/main/reviewService";
import { Store } from "../src/main/store";

interface FakePrState {
  state: "OPEN" | "MERGED" | "CLOSED";
  head: string;
  threads: Array<{ isResolved: boolean; author: string }>;
  checks: Array<{ __typename: "CheckRun"; name: string; status: string; conclusion: string | null }>;
}

/** Fake agent that also records every prompt it receives. */
class RecordingAgent implements ReviewAgent {
  readonly name: string = "Recorder";
  readonly prompts: string[] = [];
  private readonly inner: FakeAgent = new FakeAgent(0);

  runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply> {
    this.prompts.push(prompt);
    return this.inner.runTurn(conversation, prompt);
  }
}

let dir: string;
let pr: FakePrState;
let calls: string[][];
let graphqlDelayMs: number;
let compareResult: { status: string; merges: number };
let agent: RecordingAgent;
/** Checks GitHub reports for the previous head when the poll asks for it; null means unknown commit. */
let previousHeadChecks: FakePrState["checks"] | null;
/** When true, gh behaves as if signed out. */
let signedOut: boolean;

function graphql(args: string[]): string {
  const previous: object | null | undefined = args.includes("hasPrevious=true")
    ? previousHeadChecks && { statusCheckRollup: { contexts: { nodes: previousHeadChecks } } }
    : undefined;
  return JSON.stringify({
    data: {
      repository: {
        previous,
        pullRequest: {
          title: "Add status column",
          url: "https://github.com/o/r/pull/7",
          state: pr.state,
          isDraft: false,
          additions: 10,
          deletions: 2,
          changedFiles: 3,
          body: "Adds a status column so orders can track payment.",
          author: { login: "mira" },
          headRefOid: pr.head,
          comments: { totalCount: 0 },
          reviewThreads: {
            nodes: pr.threads.map((thread) => ({
              isResolved: thread.isResolved,
              isOutdated: false,
              path: "orders/service.py",
              line: 12,
              comments: {
                totalCount: 2,
                nodes: [
                  { author: { login: thread.author }, body: "Reject negative totals here." },
                  { author: { login: "mira" }, body: "Will do." },
                ],
              },
            })),
          },
          commits: {
            nodes: [
              {
                commit: {
                  oid: pr.head,
                  author: { name: "Mira", user: { login: "mira" } },
                  statusCheckRollup: {
                    contexts: {
                      nodes: pr.checks,
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
  });
}

async function stubGh(args: string[]): Promise<string> {
  calls.push(args);
  if (signedOut) {
    throw new Error(`gh ${args[0]} failed: To get started with GitHub CLI, please run:  gh auth login`);
  }
  if (args[0] === "auth") return "Logged in to github.com account reviewer\n";
  if (args[0] === "api" && args[1] === "graphql") {
    if (graphqlDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, graphqlDelayMs));
    return graphql(args);
  }
  if (args[0] === "api" && args[1] === "user") return "reviewer\n";
  if (args[0] === "api" && args.includes("--jq")) return JSON.stringify(compareResult);
  return "diff --git a/x b/x\n+changed\n";
}

function makeService(store: Store): ReviewService {
  return new ReviewService({
    store,
    github: new GhCliClient(stubGh),
    agent,
    configFile: new ConfigFile(join(dir, "config.toml")),
    config: { ...defaultConfig(), defaultRepo: "o/r" },
    databasePath: ":memory:",
    demo: false,
    onChange: () => undefined,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-service-"));
  previousHeadChecks = null;
  signedOut = false;
  pr = {
    state: "OPEN",
    head: "aaaaaaa1",
    checks: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: null }],
    threads: [
      { isResolved: false, author: "reviewer" },
      { isResolved: true, author: "someone" },
    ],
  };
  calls = [];
  graphqlDelayMs = 0;
  compareResult = { status: "ahead", merges: 0 };
  agent = new RecordingAgent();
});

function agentMessages(store: Store, key: string): number {
  return store.listMessages(key).filter((message) => message.role === "agent").length;
}

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ReviewService", () => {
  it("adds a PR, runs the first look, and applies its classification and proposal", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    expect(await service.addPr("https://github.com/o/r/pull/7")).toEqual({ ok: true, key: "o/r#7" });
    await service.turns.whenIdle("o/r#7");

    const tracked = store.getPr("o/r#7");
    expect(tracked).toMatchObject({
      section: "needsReview",
      ciStatus: "pending",
      threadsTotal: 1,
      threadsUnresolved: 1,
      lastReviewedSha: "aaaaaaa1",
      triageTag: "Schema or API endpoints",
    });
    expect(tracked?.summary).not.toBe("");
    expect(store.listPendingProposals().map((proposal) => proposal.key)).toEqual(["personal_code_paths"]);
    expect(
      store
        .listMessages("o/r#7")
        .some((message) => message.body.startsWith("Reclassified → **Needs review**")),
    ).toBe(true);
    expect(await service.addPr("7")).toMatchObject({ ok: false });
  });

  it("follows up on a new head commit using the unreviewed range", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");

    pr.head = "bbbbbbb2";
    pr.threads[0].isResolved = true;
    await service.pollPr("o/r#7");
    await service.turns.whenIdle("o/r#7");

    expect(calls).toContainEqual([
      "api",
      "-H",
      "Accept: application/vnd.github.diff",
      "repos/o/r/compare/aaaaaaa1...bbbbbbb2",
    ]);
    expect(store.getPr("o/r#7")).toMatchObject({
      lastReviewedSha: "bbbbbbb2",
      section: "quickGlance",
      threadsUnresolved: 0,
    });
    const bodies: string[] = store.listMessages("o/r#7").map((message) => message.body);
    expect(bodies).toContain("1 of your threads resolved");
  });

  it("moves merged PRs to Done unconditionally and stops polling them", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    store.movePr("o/r#7", "waitingOnAuthor", 0);

    pr.state = "MERGED";
    await service.pollPr("o/r#7");
    expect(store.getPr("o/r#7")).toMatchObject({ section: "done", state: "merged" });

    const before: number = calls.length;
    await service.pollAll();
    expect(calls.length).toBe(before);
  });

  it("catches up once on an unreviewed head after a restart, including a missed first look", async () => {
    const store: Store = new Store(":memory:");
    const first: ReviewService = makeService(store);
    await first.addPr("7");
    await first.turns.whenIdle("o/r#7");
    // The previous process recorded the new head but quit before the follow-up ran.
    pr.head = "bbbbbbb2";
    store.updatePr("o/r#7", { headSha: "bbbbbbb2" });
    const never = store.insertPr({
      repo: "o/r",
      number: 8,
      title: "t",
      url: "https://github.com/o/r/pull/8",
      author: "a",
      state: "open",
    });
    store.updatePr(never.key, { headSha: "bbbbbbb2" });

    const restarted: ReviewService = makeService(store);
    await restarted.pollAll();
    await Promise.all([restarted.turns.whenIdle("o/r#7"), restarted.turns.whenIdle(never.key)]);

    expect(calls).toContainEqual([
      "api",
      "-H",
      "Accept: application/vnd.github.diff",
      "repos/o/r/compare/aaaaaaa1...bbbbbbb2",
    ]);
    expect(store.getPr("o/r#7")?.lastReviewedSha).toBe("bbbbbbb2");
    expect(store.getPr(never.key)?.lastReviewedSha).toBe("bbbbbbb2");
    const counts: number[] = [agentMessages(store, "o/r#7"), agentMessages(store, never.key)];

    await restarted.pollAll();
    await Promise.all([restarted.turns.whenIdle("o/r#7"), restarted.turns.whenIdle(never.key)]);
    expect([agentMessages(store, "o/r#7"), agentMessages(store, never.key)]).toEqual(counts);
  });

  it("shares one in-flight poll between overlapping callers", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    pr.head = "ccccccc3";
    graphqlDelayMs = 20;
    const before: number = calls.filter((args) => args[1] === "graphql").length;

    await Promise.all([service.pollPr("o/r#7"), service.pollPr("o/r#7")]);
    await service.turns.whenIdle("o/r#7");

    // One shared poll plus one fetch of thread text for the resulting follow-up turn.
    expect(calls.filter((args) => args[1] === "graphql").length).toBe(before + 2);
    expect(
      store.listMessages("o/r#7").filter((message) => message.body.startsWith("New commits")).length,
    ).toBe(1);
  });

  it("gives the first look the PR description and the reviewer's thread text", async () => {
    const service: ReviewService = makeService(new Store(":memory:"));
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    const prompt: string = agent.prompts[0];
    expect(prompt).toContain("Adds a status column so orders can track payment.");
    expect(prompt).toContain("`orders/service.py:12` (unresolved)");
    expect(prompt).toContain("**reviewer**: Reject negative totals here.");
    expect(prompt).not.toContain("**someone**");
  });

  it("falls back to the whole-PR patch when the range contains a merge commit", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    pr.head = "ddddddd4";
    compareResult = { status: "ahead", merges: 1 };
    const before: number = calls.length;

    await service.pollPr("o/r#7");
    await service.turns.whenIdle("o/r#7");

    const later: string[][] = calls.slice(before);
    expect(later).toContainEqual(["pr", "diff", "7", "--repo", "o/r"]);
    expect(later.some((args) => args.includes("Accept: application/vnd.github.diff"))).toBe(false);
    expect(agent.prompts.at(-1)).toContain("the patch shown is the whole PR, not an increment");
    expect(store.getPr("o/r#7")?.lastReviewedSha).toBe("ddddddd4");
  });

  it("treats repository names case-insensitively when detecting duplicates", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    expect(await service.addPr("https://github.com/O/R/pull/7")).toMatchObject({ ok: false });
    // A row stored with mixed case before keys were lowercased still counts.
    store.insertPr({
      repo: "O/R",
      number: 9,
      title: "t",
      url: "https://github.com/O/R/pull/9",
      author: "a",
      state: "open",
    });
    expect(await service.addPr("o/r#9")).toMatchObject({ ok: false });
    expect(store.listPrs()).toHaveLength(2);
  });

  it("records the last completed CI result and keeps it through the next run", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    expect(store.getPr("o/r#7")).toMatchObject({ ciStatus: "pending", lastCiResult: null });

    pr.checks = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
    await service.pollPr("o/r#7");
    expect(store.getPr("o/r#7")).toMatchObject({ ciStatus: "failing", lastCiResult: "failing" });

    pr.head = "eeeeeee5";
    pr.checks = [{ __typename: "CheckRun", name: "test", status: "QUEUED", conclusion: null }];
    await service.pollPr("o/r#7");
    await service.turns.whenIdle("o/r#7");
    expect(store.getPr("o/r#7")).toMatchObject({ ciStatus: "pending", lastCiResult: "failing" });

    // The run on eeeeeee5 passes between polls, then a push starts a new run before the next poll.
    previousHeadChecks = [
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
    ];
    pr.head = "fffffff6";
    calls = [];
    await service.pollPr("o/r#7");
    await service.turns.whenIdle("o/r#7");
    expect(calls[0]).toContain("previousOid=eeeeeee5");
    expect(store.getPr("o/r#7")).toMatchObject({ ciStatus: "pending", lastCiResult: "passing" });
  });

  it("shows the gh auth banner per failure episode and clears it after a successful call", async () => {
    const store: Store = new Store(":memory:");
    const service: ReviewService = makeService(store);
    await service.addPr("7");
    await service.turns.whenIdle("o/r#7");
    expect(service.snapshot().ghAuth).toEqual({ problem: "none", detail: "", episode: 0 });

    signedOut = true;
    await service.pollPr("o/r#7");
    expect(service.snapshot().ghAuth).toMatchObject({ problem: "unauthenticated", episode: 1 });
    expect(service.snapshot().ghAuth.detail).toContain("gh auth login");

    // Background polls do not re-show a banner the user dismissed; a Sync does.
    await service.pollPr("o/r#7");
    expect(service.snapshot().ghAuth.episode).toBe(1);
    await service.syncPr("o/r#7");
    expect(service.snapshot().ghAuth.episode).toBe(2);

    signedOut = false;
    await service.syncPr("o/r#7");
    expect(service.snapshot().ghAuth).toMatchObject({ problem: "none", episode: 2 });

    // Check again keeps the banner while still signed out; once signed in it clears and polls.
    signedOut = true;
    await service.pollPr("o/r#7");
    await service.recheckGhAuth();
    expect(service.snapshot().ghAuth).toMatchObject({ problem: "unauthenticated", episode: 3 });
    signedOut = false;
    calls = [];
    await service.recheckGhAuth();
    expect(service.snapshot().ghAuth).toMatchObject({ problem: "none", episode: 3 });
    expect(calls.some((args: string[]) => args[1] === "graphql")).toBe(true);
  });
});
