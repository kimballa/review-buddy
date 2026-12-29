// Demo mode: an in-memory fake GitHub and seeded queue so the UI can be explored without gh or Codex.

import { templateFor } from "../core/skills";
import { rollUpCi } from "../shared/ciStatus";
import type { CheckContext } from "../shared/ciStatus";
import type { GhAuthProblem, GhAuthStatus } from "../shared/ghAuth";
import type { CiResult, MessageRole, PrRef, PrState, SectionId, ToolCallDetails } from "../shared/types";
import { issueDiscussion } from "../shared/issueDiscussion";
import type { ChangedFile, GitHubAdapter, IncrementCheck, PrSnapshot, ReviewPatch } from "../core/github";
import type { Store } from "../core/store";
import { DEMO_FILES, demoFile, demoFilePaths } from "./demoFiles";

interface DemoPr {
  repo: string;
  number: number;
  title: string;
  author: string;
  state: PrState;
  section: SectionId;
  checks: CheckContext[];
  /** Checks reported once a running demo CI "finishes" after a few polls. */
  finished: CheckContext[];
  /** Seeded result of the previous completed CI run (drives the dot color while running). */
  lastCi: CiResult | null;
  threads: number;
  unresolved: number;
  tag: string;
  summary: string;
  messages: Array<{ role: MessageRole; body: string; toolCall?: ToolCallDetails }>;
}

function run(name: string, status: string, conclusion: string | null): CheckContext {
  return { kind: "CheckRun", name, status, conclusion };
}

const PASSING: CheckContext[] = [run("lint", "COMPLETED", "SUCCESS"), run("test", "COMPLETED", "SUCCESS")];
const RUNNING: CheckContext[] = [run("lint", "COMPLETED", "SUCCESS"), run("test", "IN_PROGRESS", null)];
const FAILING: CheckContext[] = [run("lint", "COMPLETED", "SUCCESS"), run("e2e", "COMPLETED", "FAILURE")];

const DEMO_PRS: DemoPr[] = [
  {
    repo: "kimballa/review-buddy",
    number: 1412,
    title: "Add order status column and charge action",
    author: "mira",
    state: "open",
    section: "needsReview",
    checks: RUNNING,
    finished: PASSING,
    lastCi: "passing",
    threads: 3,
    unresolved: 2,
    tag: "Schema or API endpoints",
    summary:
      "Adds order status tracking: one migration, one new REST action, and a service-layer state machine.",
    messages: [
      { role: "activity", body: "Added to the queue (14 files, +612 −88)." },
      { role: "activity", body: "Handed to Codex: first look." },
      {
        role: "tool",
        body: "Searching files.",
        toolCall: {
          input: JSON.stringify({ command: "rg -n 'status' db/migrations" }, null, 2),
          output: JSON.stringify(
            { aggregatedOutput: "db/migrations/0412_order_status.sql:3:ADD COLUMN status;" },
            null,
            2,
          ),
        },
      },
      {
        role: "reasoning",
        body: "**Checking the migration and transaction boundary**\n\nThe migration backfills existing orders. I’ll check whether the status change and ledger debit commit together.",
      },
      {
        role: "agent",
        body: [
          "### First look",
          "",
          "**Shape:** Complex · **Flags:** schema change, API endpoint · **Depth:** read closely",
          "",
          "Adds `orders.status` and `POST /orders/{id}/charge`.",
          "",
          "The new state machine lives in `src/orders/service.py`:",
          "",
          "```reviewbuddy-diff",
          JSON.stringify({
            file: "src/orders/service.py",
            line: 30,
            endLine: 37,
            reason: "Check the approved → paid edge.",
          }),
          "```",
          "",
          "```reviewbuddy-file",
          JSON.stringify({ file: "docs/orders.md", reason: "The states are documented here." }),
          "```",
          "",
          "```reviewbuddy-questions",
          JSON.stringify({ questions: ["Is the backfill safe on the production table size?"] }),
          "```",
          "",
          "```reviewbuddy-attention",
          JSON.stringify({
            locations: [
              {
                file: "db/migrations/0412_order_status.sql",
                line: 5,
                endLine: 6,
                reason: "The backfill runs in one transaction.",
              },
              {
                file: "src/orders/service.py",
                line: 30,
                endLine: 37,
                reason: "New state machine.",
              },
            ],
          }),
          "```",
          "",
          "```reviewbuddy-classification",
          JSON.stringify({
            section: "needsReview",
            tag: "Schema or API endpoints",
            recommendation: "needsReview",
            reason: "Adds a DB column and a new REST action; the backfill needs a careful read.",
            summary: "",
          }),
          "```",
        ].join("\n"),
      },
      {
        role: "activity",
        body: "Reclassified: Untriaged → **Needs review**; latest update by mira. Adds a DB column and a new REST action.",
      },
      {
        role: "user",
        body: "Does the ledger debit happen inside the same transaction as the status change?",
      },
      {
        role: "agent",
        body: "Yes — `charge_order` runs inside `unit_of_work()` (see `service.py:34`), so a failed debit rolls back the status change.",
      },
    ],
  },
  {
    repo: "kimballa/review-buddy",
    number: 1419,
    title: "Fix flaky snapshot test",
    author: "devon",
    state: "open",
    section: "quickGlance",
    checks: PASSING,
    finished: PASSING,
    lastCi: "passing",
    threads: 1,
    unresolved: 0,
    tag: "Mechanical",
    summary: "Pins the snapshot viewport and waits for fonts before capture.",
    messages: [
      { role: "activity", body: "New commits: 9f2c1ab → 4e8d0c2 by devon" },
      {
        role: "agent",
        body: "Follow-up: your one thread is addressed — the test now awaits `document.fonts.ready`. **Addressed: 1 of 1 threads.**",
      },
    ],
  },
  {
    repo: "kimballa/review-buddy",
    number: 1423,
    title: "Tighten CODEOWNERS for src/auth",
    author: "reviewer",
    state: "open",
    section: "needsReview",
    checks: RUNNING,
    finished: FAILING,
    lastCi: "failing",
    threads: 0,
    unresolved: 0,
    tag: "Security, auth, permissions",
    summary: "Changes reviewers for the auth package.",
    messages: [],
  },
  {
    repo: "kimballa/robots",
    number: 88,
    title: "Bump numpy to 2.3",
    author: "dependabot",
    state: "open",
    section: "untriaged",
    checks: RUNNING,
    finished: PASSING,
    lastCi: null,
    threads: 0,
    unresolved: 0,
    tag: "",
    summary: "",
    messages: [],
  },
  {
    repo: "kimballa/review-buddy",
    number: 1398,
    title: "Draft: split integration tests into shards",
    author: "kai",
    state: "draft",
    section: "waitingOnAuthor",
    checks: [],
    finished: [],
    lastCi: null,
    threads: 4,
    unresolved: 4,
    tag: "Complex",
    summary: "Splits the nightly test run across four shards.",
    messages: [],
  },
  {
    repo: "kimballa/review-buddy",
    number: 1377,
    title: "Show review status in search results",
    author: "lee",
    state: "merged",
    section: "done",
    checks: PASSING,
    finished: PASSING,
    lastCi: "passing",
    threads: 2,
    unresolved: 0,
    tag: "Trivial",
    summary: "",
    messages: [{ role: "activity", body: "PR merged; moved to Done. No longer polled." }],
  },
];

const DEMO_DIFF: string = `diff --git a/src/orders/service.py b/src/orders/service.py
@@ -41,6 +41,12 @@ class OrderService:
+    def charge_order(self, order: Order) -> None:
+        if order.status != "approved":
+            raise InvalidTransition(order.status)
`;

const DEMO_BASE_SHA = "ba5e".repeat(10);

const DEMO_LATENCY_MS: number = 1500;

/** What the demo's fake `gh` reports for each simulated auth problem. */
const DEMO_AUTH_ERRORS: Readonly<Record<GhAuthProblem, string>> = {
  unauthenticated:
    "gh api failed: To get started with GitHub CLI, please run:  gh auth login\n" +
    "Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.",
  missing: "gh api failed: spawn gh ENOENT",
};

/** Fake GitHub serving the seeded demo PRs; running CI completes after a few polls. */
export class DemoGitHub implements GitHubAdapter {
  private readonly polls: Map<string, number> = new Map();
  private readonly authFailure: GhAuthProblem | undefined;

  /**
   * Creates the fake.
   *
   * @param authFailure Simulated `gh` problem (signed out or not installed) that makes every PR
   *   fetch fail, so the GitHub auth banner can be shown in the demo; undefined behaves normally.
   */
  constructor(authFailure?: GhAuthProblem) {
    this.authFailure = authFailure;
  }

  /** @inheritdoc */
  async fetchStack(_repo: string, stackNumber: number): Promise<number[]> {
    if (this.authFailure) throw new Error(DEMO_AUTH_ERRORS[this.authFailure]);
    return [stackNumber, stackNumber + 1, stackNumber + 2];
  }

  /** @inheritdoc */
  async fetchPr(ref: PrRef): Promise<PrSnapshot> {
    // Network-like latency so Sync's in-progress state is visible in the demo.
    await new Promise((resolve) => setTimeout(resolve, DEMO_LATENCY_MS));
    if (this.authFailure) throw new Error(DEMO_AUTH_ERRORS[this.authFailure]);
    const key: string = `${ref.repo}#${ref.number}`;
    const count: number = (this.polls.get(key) ?? 0) + 1;
    this.polls.set(key, count);
    const demo: DemoPr | undefined = DEMO_PRS.find((pr) => pr.repo === ref.repo && pr.number === ref.number);
    // Keep CI "running" for several minutes so the breathing indicator is visible in the demo.
    const checks: CheckContext[] = demo
      ? demo.checks === RUNNING && count > 6
        ? demo.finished
        : demo.checks
      : RUNNING;
    return {
      title: demo?.title ?? `Demo PR ${key}`,
      url: `https://github.com/${ref.repo}/pull/${ref.number}`,
      author: demo?.author ?? "octocat",
      state: demo?.state ?? "open",
      headSha: `demo${ref.number}0000000000000000000000000000000000`.slice(0, 40),
      baseSha: DEMO_BASE_SHA,
      headAuthor: demo?.author ?? "octocat",
      ci: rollUpCi(checks),
      previousHeadCi: null,
      reviewerThreads: demo?.threads ?? 0,
      reviewerThreadsUnresolved: demo?.unresolved ?? 0,
      commentCount: 0,
      changedFiles: 3,
      additions: 42,
      deletions: 7,
      body: demo?.summary ?? "",
      reviewerThreadDetails: [],
    };
  }

  /** @inheritdoc */
  async fetchDiff(): Promise<string> {
    return DEMO_DIFF;
  }

  /** @inheritdoc */
  async fetchDiffFromFiles(): Promise<ReviewPatch> {
    return { patch: DEMO_DIFF, incomplete: false };
  }

  /** @inheritdoc */
  async fetchChangedFiles(): Promise<ChangedFile[]> {
    return DEMO_FILES;
  }

  /** @inheritdoc */
  async fetchFilePaths(): Promise<string[]> {
    return demoFilePaths();
  }

  /** @inheritdoc */
  async fetchFile(_ref: PrRef, _sha: string, path: string): Promise<string> {
    return demoFile(path);
  }

  /** @inheritdoc */
  async fetchCompareDiff(): Promise<string> {
    return DEMO_DIFF;
  }

  /** @inheritdoc */
  async postComment(): Promise<void> {
    // The demo never touches GitHub; the comment is accepted and dropped.
    await new Promise((resolve) => setTimeout(resolve, DEMO_LATENCY_MS));
  }

  /** @inheritdoc */
  async checkIncrement(): Promise<IncrementCheck> {
    return { linear: true, reason: "" };
  }

  /** @inheritdoc */
  async viewerLogin(): Promise<string> {
    return "reviewer";
  }

  /** @inheritdoc */
  async authStatus(): Promise<GhAuthStatus> {
    if (!this.authFailure) return { problem: "none", detail: "" };
    const detail: string =
      this.authFailure === "missing"
        ? "spawn gh ENOENT"
        : "You are not logged into any GitHub hosts. To log in, run: gh auth login";
    return { problem: this.authFailure, detail };
  }
}

/**
 * Seeds an empty store with the demo queue and conversations.
 *
 * @param store Store to fill; expected to be empty (demo mode uses a fresh temporary database).
 */
export async function seedDemo(store: Store): Promise<void> {
  const github: DemoGitHub = new DemoGitHub();
  for (const demo of DEMO_PRS) {
    const ref: PrRef = { repo: demo.repo, number: demo.number };
    const snap: PrSnapshot = await github.fetchPr(ref);
    const pr = store.insertPr({
      ...ref,
      title: demo.title,
      url: snap.url,
      author: demo.author,
      state: demo.state,
    });
    store.updatePr(pr.key, {
      headSha: snap.headSha,
      lastReviewedSha: demo.section === "untriaged" ? "" : snap.headSha,
      baseSha: snap.baseSha,
      headAuthor: demo.author,
      ciStatus: snap.ci.status,
      ciDetail: snap.ci.detail,
      lastCiResult: demo.lastCi,
      threadsTotal: demo.threads,
      threadsUnresolved: demo.unresolved,
      summary: demo.summary,
      triageTag: demo.tag,
    });
    store.movePr(pr.key, demo.section, Number.MAX_SAFE_INTEGER);
    for (const [index, message] of demo.messages.entries()) {
      if (message.toolCall) {
        store.recordToolActivity(pr.key, message.body, { id: `demo-${index}`, ...message.toolCall }, {});
      } else {
        store.addMessage(pr.key, message.role, message.body, {
          template: message.body.startsWith("Handed to") ? templateFor("on-first-look") : "",
          ...(message.role === "agent" && { reviewHead: snap.headSha, reviewBase: snap.baseSha }),
        });
      }
    }
  }
  const key = "kimballa/review-buddy#1412";
  const reviewer = "Migration Reviewer";
  const issue = store.createIssue(key, reviewer, {
    body: "The backfill runs in a single transaction. How many rows will it lock, and can we batch the updates?",
    file: "db/migrations/0412_order_status.sql",
    line: 3,
    endLine: 6,
    priority: "P1",
    code: "C-3",
    status: "open",
  });
  store.addMessage(key, "activity", "Issue C-3 created.", { issueId: issue.id, issueEvent: "created" });
  store.addMessage(key, "activity", "Launching " + reviewer + "...", { launch: reviewer });
  store.addMessage(key, "activity", "ReviewBuddy requested a review.", {
    template: templateFor("specialist-review"),
    reviewer,
  });
  store.addMessage(key, "agent", "The backfill runs in one transaction. Ask how many rows it will lock.", {
    reviewer,
  });
  store.addMessage(
    key,
    "agent",
    "Migration review confirms the backfill risk. Ask for row counts before approving.",
  );
  store.addMessage(key, "user", issueDiscussion(issue, "Can we get row counts before approving?"));
  store.addProposal(
    "kimballa/review-buddy#1412",
    "personal_code_paths",
    ["src/orders/", "src/auth/"],
    "You reviewed every orders and auth change this month.",
  );
}
