// Rolls GitHub check runs and commit statuses up into a single red/yellow/green CI status.

import type { CiResult, CiStatus } from "./types";

/** A GitHub Actions check run as returned by the GraphQL statusCheckRollup contexts. */
export interface CheckRunContext {
  /** Discriminator from GraphQL `__typename`. */
  kind: "CheckRun";
  /** Check name. */
  name: string;
  /** Run status, e.g. QUEUED, IN_PROGRESS, COMPLETED, WAITING, PENDING, REQUESTED. */
  status: string;
  /** Conclusion once completed, e.g. SUCCESS, FAILURE, SKIPPED; null while running. */
  conclusion: string | null;
  workflowRun?: {
    workflowId: string;
    event: string;
    ref?: string;
    runNumber: number;
    pullRequestId?: number;
    cancelled?: boolean;
  };
}

/** A legacy commit status as returned by the GraphQL statusCheckRollup contexts. */
export interface StatusContext {
  /** Discriminator from GraphQL `__typename`. */
  kind: "StatusContext";
  /** Status context name. */
  name: string;
  /** Status state: SUCCESS, PENDING, EXPECTED, FAILURE, or ERROR. */
  state: string;
}

/** Any check context contributing to the rollup. */
export type CheckContext = CheckRunContext | StatusContext;

/** Rolled-up CI result plus a short description for tooltips. */
export interface CiRollup {
  /** Overall status. */
  status: CiStatus;
  /** Human-readable detail, e.g. "3 of 5 checks done" or "1 failing: lint". */
  detail: string;
}

const FAILING_CONCLUSIONS: ReadonlySet<string> = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
]);

type ContextOutcome = "pass" | "fail" | "pending";

function outcomeOf(context: CheckContext): ContextOutcome {
  if (context.kind === "StatusContext") {
    const state: string = context.state.toUpperCase();
    if (state === "SUCCESS") return "pass";
    if (state === "FAILURE" || state === "ERROR") return "fail";
    return "pending";
  }
  if (context.status.toUpperCase() !== "COMPLETED" || context.conclusion === null) {
    return "pending";
  }
  return FAILING_CONCLUSIONS.has(context.conclusion.toUpperCase()) ? "fail" : "pass";
}

function latestChecks(contexts: readonly CheckContext[]): CheckContext[] {
  const latest = new Map<string, number>();
  const latestWorkflow = new Map<string, number>();
  const keyed = contexts.map((context) => {
    const run = context.kind === "CheckRun" ? context.workflowRun : undefined;
    if (!run) return { context };
    const scope = isPullRequestWorkflow(run.event) ? run.pullRequestId : run.ref;
    if (!scope) return { context };
    const workflowKey = JSON.stringify([run.workflowId, run.event, scope]);
    latestWorkflow.set(workflowKey, Math.max(latestWorkflow.get(workflowKey) ?? 0, run.runNumber));
    const key = JSON.stringify([workflowKey, context.name]);
    latest.set(key, Math.max(latest.get(key) ?? 0, run.runNumber));
    return { context, key, workflowKey, run };
  });
  return keyed
    .filter(({ context, key, workflowKey, run }) => {
      if (!key || !workflowKey || !run) return true;
      // A superseded PR workflow can contain failed jobs and unexpanded matrix names.
      if (
        isPullRequestWorkflow(run.event) &&
        run.cancelled &&
        run.runNumber !== latestWorkflow.get(workflowKey)
      ) {
        return false;
      }
      if (run.runNumber === latest.get(key)) return true;
      // A cancellation can be superseded only within a known PR.
      const cancelled = context.kind === "CheckRun" && context.conclusion?.toUpperCase() === "CANCELLED";
      return isPullRequestWorkflow(run.event) ? !cancelled : cancelled;
    })
    .map(({ context }) => context);
}

export function isPullRequestWorkflow(event: string): boolean {
  return event === "pull_request" || event === "pull_request_target";
}

/**
 * Rolls check contexts up into one status.
 *
 * Any running or queued context makes the result `pending` (CI is still running, even if some
 * checks already failed); once everything has completed, any failure is `failing` and otherwise
 * (success, neutral, or skipped) `passing`. No contexts at all yields `none`.
 *
 * @param contexts Check runs and commit statuses for the PR head commit.
 * @returns The rollup and a short description.
 */
export function rollUpCi(contexts: readonly CheckContext[]): CiRollup {
  const current = latestChecks(contexts);
  if (current.length === 0) {
    return { status: "none", detail: "No CI checks" };
  }
  const failing: string[] = [];
  let pending: number = 0;
  for (const context of current) {
    const outcome: ContextOutcome = outcomeOf(context);
    if (outcome === "fail") failing.push(context.name);
    if (outcome === "pending") pending += 1;
  }
  const failures: string = `${failing.length} failing: ${failing.join(", ")}`;
  if (pending > 0) {
    const done: number = current.length - pending;
    const soFar: string = failing.length > 0 ? `; ${failures}` : "";
    return { status: "pending", detail: `${done} of ${current.length} checks done${soFar}` };
  }
  if (failing.length > 0) {
    return { status: "failing", detail: failures };
  }
  return { status: "passing", detail: `All ${current.length} checks passed` };
}

/**
 * Updates the stored result of the last completed CI run.
 *
 * @param previous Stored result, or null before any run has completed.
 * @param status Current rollup status.
 * @returns The current status when CI has completed (`passing`/`failing`), otherwise `previous`.
 */
export function nextLastCiResult(previous: CiResult | null, status: CiStatus): CiResult | null {
  return status === "passing" || status === "failing" ? status : previous;
}

/** Dot color: the last completed run's result (yellow before any), or gray without CI. */
export type CiDotColor = "green" | "red" | "yellow" | "gray";

/** How the PR row's CI dot is drawn and announced. */
export interface CiIndicatorState {
  /** Dot color. */
  color: CiDotColor;
  /** True while CI is running. */
  breathing: boolean;
  /** Accessible label and tooltip text. */
  label: string;
}

/**
 * Maps the current CI status and the last completed result to the dot's appearance.
 *
 * Breathing means CI is running; color always reports how the last completed run did (green
 * passed, red failed, yellow when no run has completed yet). A finished run shows its own result
 * steadily, and no checks at all is gray.
 *
 * @param status Current rollup status.
 * @param lastResult Result of the last completed run, or null before any completed.
 * @param detail Rollup detail appended to the label.
 * @returns Color, breathing flag, and label such as "CI running — last run passed — 1 of 2 checks done".
 */
export function ciIndicator(status: CiStatus, lastResult: CiResult | null, detail: string): CiIndicatorState {
  const suffix: string = detail ? ` — ${detail}` : "";
  switch (status) {
    case "none":
      return { color: "gray", breathing: false, label: `No CI${suffix}` };
    case "passing":
      return { color: "green", breathing: false, label: `CI passed${suffix}` };
    case "failing":
      return { color: "red", breathing: false, label: `CI failed${suffix}` };
    case "pending": {
      const color: CiDotColor =
        lastResult === "passing" ? "green" : lastResult === "failing" ? "red" : "yellow";
      const previous: string =
        lastResult === "passing"
          ? "last run passed"
          : lastResult === "failing"
            ? "last run failed"
            : "first run";
      return { color, breathing: true, label: `CI running — ${previous}${suffix}` };
    }
  }
}
