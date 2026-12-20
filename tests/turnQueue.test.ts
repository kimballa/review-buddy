// Turn scheduling: only one turn runs per PR; activity arriving mid-turn collapses into a single
// follow-up; user messages typed mid-turn are queued (not lost) and run before the follow-up.

import { describe, expect, it } from "vitest";
import { TurnQueue } from "../src/main/turnQueue";
import type { TurnJob } from "../src/main/turnQueue";

function controlledRunner(): {
  jobs: TurnJob[];
  release: () => void;
  run: (key: string, job: TurnJob) => Promise<void>;
} {
  const jobs: TurnJob[] = [];
  const pending: Array<() => void> = [];
  return {
    jobs,
    release: () => pending.shift()?.(),
    run: (_key: string, job: TurnJob) =>
      new Promise<void>((resolve) => {
        jobs.push(job);
        pending.push(resolve);
      }),
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("TurnQueue", () => {
  it("collapses activity during a turn into one follow-up after queued messages", async () => {
    const runner = controlledRunner();
    const queue: TurnQueue = new TurnQueue(runner.run);
    queue.requestFirstLook("pr");
    queue.requestFollowUp("pr", "commit 1");
    queue.submitMessage("pr", { id: 1, body: "question A" });
    queue.requestFollowUp("pr", "commit 2");
    queue.submitMessage("pr", { id: 3, body: "question B" });
    expect(queue.activity("pr")).toEqual({ running: true, pendingFollowUp: true, queuedMessageIds: [1, 3] });

    runner.release();
    await flush();
    expect(queue.activity("pr")).toEqual({ running: true, pendingFollowUp: true, queuedMessageIds: [] });
    runner.release();
    await flush();
    runner.release();
    await queue.whenIdle("pr");

    expect(runner.jobs).toEqual([
      { kind: "firstLook" },
      { kind: "chat", messages: ["question A", "question B"] },
      { kind: "followUp", activity: ["commit 1", "commit 2"], newRevision: false },
    ]);
    expect(queue.activity("pr")).toEqual({ running: false, pendingFollowUp: false, queuedMessageIds: [] });
  });

  it("starts a follow-up immediately when idle and keeps PRs independent", async () => {
    const runner = controlledRunner();
    const queue: TurnQueue = new TurnQueue(runner.run);
    queue.requestFollowUp("a", "new comment");
    queue.submitMessage("b", { id: 1, body: "hi" });
    expect(runner.jobs).toEqual([
      { kind: "followUp", activity: ["new comment"], newRevision: false },
      { kind: "chat", messages: ["hi"] },
    ]);
    runner.release();
    runner.release();
    await Promise.all([queue.whenIdle("a"), queue.whenIdle("b")]);
  });

  it("runs a pending follow-up before approved specialists", async () => {
    const runner = controlledRunner();
    const queue = new TurnQueue(runner.run);
    queue.submitMessage("pr", { id: 1, body: "question" });
    queue.requestReviewers("pr", 2);
    queue.requestFollowUp("pr", "new head");
    runner.release();
    await flush();
    expect(runner.jobs.at(-1)).toEqual({ kind: "followUp", activity: ["new head"], newRevision: false });
    runner.release();
    await flush();
    expect(runner.jobs.at(-1)).toEqual({ kind: "reviewers", requestId: 2 });
    runner.release();
    await queue.whenIdle("pr");
  });

  it("keeps a reviewer selection retry requested while the stopped selection settles", async () => {
    const runner = controlledRunner();
    const queue = new TurnQueue(runner.run);
    queue.requestReviewerSelection("pr", 2);
    queue.requestReviewerSelection("pr", 2);
    queue.pause("pr");
    queue.requestReviewerSelection("pr", 2);
    queue.resume("pr");
    expect(runner.jobs).toHaveLength(1);
    runner.release();
    await flush();
    expect(runner.jobs).toEqual([
      { kind: "reviewerSelection", requestId: 2 },
      { kind: "reviewerSelection", requestId: 2 },
    ]);
    runner.release();
    await queue.whenIdle("pr");
  });

  it("keeps draining after a failed turn", async () => {
    const jobs: TurnJob[] = [];
    const queue: TurnQueue = new TurnQueue(async (_key, job) => {
      jobs.push(job);
      if (job.kind === "firstLook") throw new Error("boom");
    });
    queue.requestFirstLook("pr");
    queue.submitMessage("pr", { id: 1, body: "still there?" });
    await queue.whenIdle("pr");
    expect(jobs.map((job) => job.kind)).toEqual(["firstLook", "chat"]);
  });
});
