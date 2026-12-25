// GitHub access from a Claude Code cloud session, whose proxy refuses GraphQL. Everything goes over
// REST, plus the proxy's own route for review threads, which REST has no resolution state for.

import {
  FILE_FIELDS,
  FILES_PER_PAGE,
  GitHubCli,
  MAX_LISTED_FILES,
  MAX_THREAD_COMMENTS,
  obj,
  text,
} from "./github";
import type { Json } from "./github";
import type { PrRef } from "../shared/types";

/** As many as `PR_QUERY` reads. */
const MAX_THREADS = 100;

function list(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

/** A login as GraphQL gives it, which is without the `[bot]` that REST appends. */
function login(user: unknown): string {
  return text(obj(user).login).replace(/\[bot\]$/, "");
}

/** `GitHubAdapter` for Claude Code cloud sessions. */
export class GitHubClaudeCloud extends GitHubCli {
  /** @inheritdoc */
  override fetchDiff(ref: PrRef): Promise<string> {
    return this.run([
      "api",
      "-H",
      "Accept: application/vnd.github.diff",
      `repos/${ref.repo}/pulls/${ref.number}`,
    ]);
  }

  /** Builds the response `PR_QUERY` would have had. */
  protected override async queryPr(ref: PrRef, previousHeadSha?: string): Promise<unknown> {
    const repo = `repos/${ref.repo}`;
    const pr = obj(await this.get(`${repo}/pulls/${ref.number}`));
    const headSha = text(obj(pr.head).sha);
    const [commit, head, previous, threads] = await Promise.all([
      this.get(`${repo}/commits/${headSha}`).then(obj),
      this.checks(repo, headSha),
      previousHeadSha ? this.previousChecks(repo, previousHeadSha) : null,
      this.reviewThreads(ref),
    ]);
    const author = obj(obj(commit.commit).author);
    return {
      data: {
        repository: {
          previous,
          pullRequest: {
            title: pr.title,
            url: pr.html_url,
            state: pr.merged_at ? "MERGED" : text(pr.state).toUpperCase(),
            isDraft: pr.draft === true,
            additions: pr.additions,
            deletions: pr.deletions,
            changedFiles: pr.changed_files,
            body: pr.body,
            author: { login: login(pr.user) },
            headRefOid: headSha,
            baseRefOid: obj(pr.base).sha,
            comments: { totalCount: pr.comments },
            reviewThreads: { nodes: threads },
            commits: {
              nodes: [
                { commit: { ...head, author: { name: author.name, user: { login: login(commit.author) } } } },
              ],
            },
          },
        },
      },
    };
  }

  /** `--paginate` can stop after the first page behind the proxy, so this asks for each page. */
  protected override async listFiles(ref: PrRef): Promise<string> {
    const endpoint = `repos/${ref.repo}/pulls/${ref.number}/files?per_page=${FILES_PER_PAGE}`;
    const lines: string[] = [];
    for (let page = 1; page <= MAX_LISTED_FILES / FILES_PER_PAGE; page++) {
      const stdout = await this.run(["api", `${endpoint}&page=${page}`, "--jq", FILE_FIELDS]);
      const batch = stdout.split("\n").filter((line) => line.trim() !== "");
      lines.push(...batch);
      if (batch.length < FILES_PER_PAGE) break;
    }
    return lines.join("\n");
  }

  /** `gh auth status` rejects the placeholder token the session holds, though requests work. */
  protected override async checkAuth(): Promise<void> {
    await this.run(["api", "user", "--silent"]);
  }

  private async get(endpoint: string): Promise<unknown> {
    return JSON.parse(await this.run(["api", endpoint]));
  }

  /** A commit's check runs and statuses, shaped as GraphQL's `statusCheckRollup`. */
  private async checks(repo: string, sha: string): Promise<Json> {
    const [checkRuns, combined, workflows] = await Promise.all([
      this.get(`${repo}/commits/${sha}/check-runs?per_page=100`).then(obj),
      this.get(`${repo}/commits/${sha}/status?per_page=100`).then(obj),
      this.get(`${repo}/actions/runs?head_sha=${sha}&per_page=100`).then(obj),
    ]);
    const runBySuite = new Map(list(workflows.workflow_runs).map((run) => [run.check_suite_id, run]));
    const nodes = [
      ...list(checkRuns.check_runs).map((check) => {
        const run = runBySuite.get(obj(check.check_suite).id);
        return {
          __typename: "CheckRun",
          name: check.name,
          status: text(check.status).toUpperCase(),
          conclusion: typeof check.conclusion === "string" ? check.conclusion.toUpperCase() : null,
          checkSuite: run && {
            branch: {
              prefix: "refs/heads/",
              name: run.head_branch,
              repository: { id: obj(run.head_repository).node_id },
            },
            workflowRun: {
              url: run.html_url,
              event: run.event,
              runNumber: run.run_number,
              workflow: { id: String(run.workflow_id) },
            },
          },
        };
      }),
      ...list(combined.statuses).map((status) => ({
        __typename: "StatusContext",
        context: status.context,
        state: text(status.state).toUpperCase(),
      })),
    ];
    return { oid: sha, statusCheckRollup: { contexts: { nodes } } };
  }

  /** Null, as from GraphQL, when GitHub no longer has the commit. */
  private async previousChecks(repo: string, sha: string): Promise<Json | null> {
    try {
      return await this.checks(repo, sha);
    } catch (error) {
      if (/HTTP (404|422)\b/.test((error as Error).message)) return null;
      throw error;
    }
  }

  private async reviewThreads(ref: PrRef): Promise<Json[]> {
    const pull = `repos/${ref.repo}/pulls/${ref.number}`;
    const threads = await this.get(`${pull}/ccr/review_threads?per_page=${MAX_THREADS}`);
    // Reading an unknown shape as "no threads" would report everything as resolved.
    if (
      !Array.isArray(threads) ||
      !threads.map(obj).every((t) => typeof t.resolved === "boolean" && Array.isArray(t.comment_ids))
    )
      throw new Error("The Claude Code proxy returned review threads in an unknown format.");
    if (!threads.length) return [];
    const comments = new Map<number, Json>();
    for (let page = 1; ; page++) {
      const batch = list(await this.get(`${pull}/comments?per_page=100&page=${page}`));
      for (const comment of batch) comments.set(Number(comment.id), comment);
      if (batch.length < 100) break;
    }
    return list(threads)
      .slice(0, MAX_THREADS)
      .map((thread) => {
        const ids = (thread.comment_ids as unknown[]).map(Number).sort((a, b) => a - b);
        return {
          isResolved: thread.resolved,
          isOutdated: thread.outdated === true,
          path: thread.path,
          line: thread.line,
          comments: {
            totalCount: ids.length,
            nodes: ids.slice(0, MAX_THREAD_COMMENTS).flatMap((id) => {
              const comment = comments.get(id);
              return comment ? [{ author: { login: login(comment.user) }, body: comment.body }] : [];
            }),
          },
        };
      });
  }
}
