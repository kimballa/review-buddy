// CI rollup and dot mapping: CI is "pending" until every check completes (failures so far are
// noted), then failing or passing; no checks is "none". The dot breathes only while running and is
// colored by the last completed run (yellow on the first run); completion updates that stored result.

import { describe, expect, it } from "vitest";
import { ciIndicator, nextLastCiResult, rollUpCi } from "../src/shared/ciStatus";
import type { CheckContext } from "../src/shared/ciStatus";

const done = (name: string, conclusion: string): CheckContext => ({
  kind: "CheckRun",
  name,
  status: "COMPLETED",
  conclusion,
});
const running = (name: string): CheckContext => ({
  kind: "CheckRun",
  name,
  status: "IN_PROGRESS",
  conclusion: null,
});

describe("rollUpCi", () => {
  it("stays pending while any check runs, noting failures so far", () => {
    expect(rollUpCi([done("lint", "SUCCESS"), done("e2e", "TIMED_OUT"), running("test")])).toEqual({
      status: "pending",
      detail: "2 of 3 checks done; 1 failing: e2e",
    });
    expect(
      rollUpCi([done("lint", "SUCCESS"), { kind: "StatusContext", name: "ci/legacy", state: "PENDING" }]),
    ).toEqual({ status: "pending", detail: "1 of 2 checks done" });
  });

  it("is failing once complete with any failure, including legacy statuses", () => {
    expect(rollUpCi([done("lint", "SUCCESS"), done("e2e", "FAILURE")]).status).toBe("failing");
    expect(rollUpCi([{ kind: "StatusContext", name: "jenkins", state: "ERROR" }]).status).toBe("failing");
  });

  it("uses the latest check on the same ref and keeps independent failures", () => {
    const run = (
      conclusion: string,
      runNumber: number,
      ref = "refs/heads/main",
      workflowId = "review",
      event = "push",
    ): CheckContext => ({
      kind: "CheckRun",
      name: "review",
      status: "COMPLETED",
      conclusion,
      workflowRun: { workflowId, event, ref, runNumber },
    });
    const latest = run("SUCCESS", 7903);
    expect(rollUpCi([latest, run("FAILURE", 7902)])).toEqual({
      status: "passing",
      detail: "All 1 checks passed",
    });
    expect(rollUpCi([latest, run("FAILURE", 7902, "refs/heads/release")]).status).toBe("failing");
    expect(rollUpCi([latest, run("CANCELLED", 7902)]).status).toBe("failing");
    expect(rollUpCi([latest, run("FAILURE", 7903)]).status).toBe("failing");
    expect(rollUpCi([latest, run("FAILURE", 1, "refs/heads/main", "another workflow")]).status).toBe(
      "failing",
    );
    expect(rollUpCi([latest, run("FAILURE", 7902, "refs/heads/main", "review", "pull_request")]).status).toBe(
      "failing",
    );
  });

  it("only removes a cancelled check when the newer run has the same explicit PR ID", () => {
    function run(conclusion: string, runNumber: number, pullRequestId?: number): CheckContext {
      return {
        kind: "CheckRun",
        name: "test",
        status: "COMPLETED",
        conclusion,
        workflowRun: {
          workflowId: "test",
          event: "pull_request",
          ref: "refs/heads/feature",
          runNumber,
          pullRequestId,
        },
      };
    }
    const latest = run("SUCCESS", 2, 7);
    expect(rollUpCi([run("CANCELLED", 1, 7), latest])).toEqual({
      status: "passing",
      detail: "All 1 checks passed",
    });
    expect(rollUpCi([run("CANCELLED", 1, 6), latest]).status).toBe("failing");
    expect(rollUpCi([run("CANCELLED", 1), latest]).status).toBe("failing");
    expect(rollUpCi([run("CANCELLED", 1), run("SUCCESS", 2)]).status).toBe("failing");
  });

  it("is passing when everything succeeded or was skipped, and none without checks", () => {
    expect(
      rollUpCi([
        done("lint", "SUCCESS"),
        done("docs", "SKIPPED"),
        { kind: "StatusContext", name: "x", state: "SUCCESS" },
      ]).status,
    ).toBe("passing");
    expect(rollUpCi([]).status).toBe("none");
  });
});

describe("ciIndicator", () => {
  it("breathes yellow on the first run", () => {
    expect(ciIndicator("pending", null, "")).toEqual({
      color: "yellow",
      breathing: true,
      label: "CI running — first run",
    });
  });

  it("breathes in the previous run's color while running again", () => {
    expect(ciIndicator("pending", "passing", "1 of 2 checks done")).toEqual({
      color: "green",
      breathing: true,
      label: "CI running — last run passed — 1 of 2 checks done",
    });
    expect(ciIndicator("pending", "failing", "")).toMatchObject({ color: "red", breathing: true });
  });

  it("shows finished runs steadily and no checks as gray", () => {
    expect(ciIndicator("failing", "passing", "")).toMatchObject({ color: "red", breathing: false });
    expect(ciIndicator("passing", "failing", "")).toMatchObject({ color: "green", breathing: false });
    expect(ciIndicator("none", "passing", "")).toMatchObject({ color: "gray", breathing: false });
  });
});

describe("nextLastCiResult", () => {
  it("records completed results and keeps the previous one while running or absent", () => {
    expect(nextLastCiResult(null, "failing")).toBe("failing");
    expect(nextLastCiResult("failing", "passing")).toBe("passing");
    expect(nextLastCiResult("passing", "pending")).toBe("passing");
    expect(nextLastCiResult(null, "none")).toBeNull();
  });
});
