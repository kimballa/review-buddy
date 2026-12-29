// GitHub access through the `gh` CLI: PR snapshots (state, CI, review threads) and patches.

import { execFile, type ExecFileException } from "node:child_process";
import { createHash } from "node:crypto";
import { isPullRequestWorkflow, rollUpCi } from "../shared/ciStatus";
import type { CheckContext, CiRollup } from "../shared/ciStatus";
import { classifyGhError, ghErrorDetail } from "../shared/ghAuth";
import type { GhAuthProblem, GhAuthStatus } from "../shared/ghAuth";
import { elapsed, log } from "./log";
import { COMMENT_OUTCOME_UNKNOWN } from "../shared/types";
import type { CommentLocation, PrRef, PrState } from "../shared/types";
import { encodePath } from "../shared/codeRefs";
import { diffFileContents, hasAllHunks, patchFromFiles } from "./filePatch";

const GITHUB_HOST = "github.com";
export const MAX_PR_DIFF_FILES = 300;
export const FILES_PER_PAGE = 100;
export const MAX_LISTED_FILES = 3_000;
const MAX_RECONSTRUCTED_HUNK_BYTES = 32 * 1024 * 1024;
const MAX_RECONSTRUCTED_BLOB_RESPONSE = 16 * 1024 * 1024;
/** Largest file shown in the app. */
const MAX_VIEWED_FILE_BYTES = 4 * 1024 * 1024;
export const FILE_FIELDS = ".[] | {filename, previous_filename, status, patch, additions, deletions, sha}";

export function isDiffTooLarge(error: unknown): boolean {
  return (
    error instanceof Error &&
    /HTTP 406\b|diff (?:exceeded|is too large)|List pull requests files|ERR_CHILD_PROCESS_STDIO_MAXBUFFER/i.test(
      error.message,
    )
  );
}

/** Longest PR description, in characters, kept from GitHub. */
export const MAX_BODY_CHARS: number = 8_000;
/** Longest single review comment, in characters, kept from GitHub. */
export const MAX_COMMENT_CHARS: number = 2_000;
/** Most comments fetched per review thread. */
export const MAX_THREAD_COMMENTS: number = 20;

/** One comment in a review thread. */
export interface ThreadComment {
  /** Comment author login. */
  author: string;
  /** Markdown text, truncated to `MAX_COMMENT_CHARS`. */
  body: string;
}

/** A review thread started by the reviewer, with its text, for agent prompts. */
export interface ReviewThread {
  /** File path the thread is on. */
  path: string;
  /** Line in the current diff, or null when GitHub has no current line (e.g. outdated). */
  line: number | null;
  /** Whether the thread is resolved. */
  isResolved: boolean;
  /** Whether later commits changed the commented lines. */
  isOutdated: boolean;
  /** Up to `MAX_THREAD_COMMENTS` comments, oldest first. */
  comments: ThreadComment[];
}

/** Whether a commit range is a plain increment of PR commits. */
export interface IncrementCheck {
  /** True when the older commit is an ancestor of the newer one and the range has no merge commits. */
  linear: boolean;
  /** Short explanation when not linear, e.g. "range contains a merge commit". */
  reason: string;
}

/** Point-in-time view of a PR used for change detection and agent context. */
export interface PrSnapshot {
  /** PR title. */
  title: string;
  /** Canonical GitHub URL. */
  url: string;
  /** PR author login. */
  author: string;
  /** Lifecycle state. */
  state: PrState;
  /** Head commit SHA. */
  headSha: string;
  /** Tip of the PR's base branch. */
  baseSha: string;
  /** Login (or name) of the head commit author. */
  headAuthor: string;
  /** Rolled-up CI status of the head commit. */
  ci: CiRollup;
  /** Rolled-up CI status of the commit requested as the previous head, or null when not requested or not found. */
  previousHeadCi: CiRollup | null;
  /** The previous head's workflow metadata could not be loaded. */
  previousHeadCiUnavailable?: boolean;
  /** Review threads started by the reviewer. */
  reviewerThreads: number;
  /** How many reviewer threads are unresolved. */
  reviewerThreadsUnresolved: number;
  /** Total PR conversation comments plus review comments, for new-comment detection. */
  commentCount: number;
  /** Files changed. */
  changedFiles: number;
  /** Lines added. */
  additions: number;
  /** Lines deleted. */
  deletions: number;
  /** PR description, truncated to `MAX_BODY_CHARS`. */
  body: string;
  /** The reviewer's threads with their comment text. */
  reviewerThreadDetails: ReviewThread[];
}

/** A file in a PR's changed-file list. */
export interface ChangedFile {
  /** Repository-relative path on the PR's head. */
  path: string;
  /** GitHub file status, e.g. `added`, `modified`, `removed`, `renamed`. */
  status: string;
  /** The file's unified-diff hunks; empty when GitHub omits them (binary or very large files). */
  patch: string;
  previousPath?: string;
  blobSha?: string;
  additions?: number;
  deletions?: number;
}

export interface ReviewPatch {
  patch: string;
  incomplete: boolean;
}

/**
 * Computes GitHub's PR Files-view anchor for a path.
 *
 * @param path Repository-relative file path.
 * @returns `diff-` followed by the SHA-256 hex digest of the path.
 */
export function diffAnchor(path: string): string {
  return `diff-${createHash("sha256").update(path).digest("hex")}`;
}

/** GitHub operations ReviewBuddy needs; implemented over `gh` and by a demo fake. */
export interface GitHubAdapter {
  /** Fetches the PR numbers in a stack, in GitHub's order. */
  fetchStack(repo: string, stackNumber: number): Promise<number[]>;
  /**
   * Fetches a PR snapshot.
   *
   * @param ref PR reference.
   * @param reviewerLogin Login whose review threads are counted.
   * @param previousHeadSha Head last seen with CI running; its rollup is returned as `previousHeadCi`
   *   so a run that finished before a new push is not lost.
   */
  fetchPr(ref: PrRef, reviewerLogin: string, previousHeadSha?: string): Promise<PrSnapshot>;
  /**
   * Fetches the full PR patch.
   *
   * @param ref PR reference.
   */
  fetchDiff(ref: PrRef): Promise<string>;
  /** Assembles a review patch from per-file responses when the full diff is unavailable. */
  fetchDiffFromFiles(
    ref: PrRef,
    revision: Pick<PrSnapshot, "headSha" | "baseSha" | "changedFiles">,
    maxApiCalls: number,
    signal?: AbortSignal,
  ): Promise<ReviewPatch>;
  /**
   * Lists the PR's changed files at its current head.
   *
   * @param ref PR reference.
   * @param headSha Expected head of the PR diff.
   */
  fetchChangedFiles(ref: PrRef, headSha: string): Promise<ChangedFile[]>;
  /** Lists the path of every file at a commit. GitHub cuts the list short for very large repositories. */
  fetchFilePaths(ref: PrRef, sha: string): Promise<string[]>;
  /** Fetches a file's text at a commit. */
  fetchFile(ref: PrRef, sha: string, path: string): Promise<string>;
  /**
   * Fetches the patch between two commits of the PR's repository.
   *
   * @param ref PR reference (for the repository).
   * @param baseSha Older commit.
   * @param headSha Newer commit.
   */
  fetchCompareDiff(ref: PrRef, baseSha: string, headSha: string): Promise<string>;
  /**
   * Checks whether `baseSha..headSha` contains only new PR commits, so its patch is a true increment.
   *
   * @param ref PR reference (for the repository).
   * @param baseSha Previously reviewed commit.
   * @param headSha Current head commit.
   * @returns Linear when the head only adds non-merge commits on top of `baseSha`.
   */
  checkIncrement(ref: PrRef, baseSha: string, headSha: string): Promise<IncrementCheck>;
  /**
   * Posts a comment on the PR as the signed-in user. Only ever called for text the user
   * has reviewed and confirmed.
   *
   * @param ref PR reference.
   * @param body Markdown comment text.
   * @param location Diff location for an inline review comment.
   */
  postComment(ref: PrRef, body: string, location?: CommentLocation): Promise<void>;
  /** Returns the login `gh` is authenticated as. */
  viewerLogin(): Promise<string>;
  /** Checks whether `gh` is installed and signed in (`gh auth status`); never rejects. */
  authStatus(): Promise<GhAuthStatus>;
}

/** Runs `gh` with arguments and optional private request input, and resolves with stdout. */
export type GhRunner = (
  args: string[],
  input?: string,
  options?: { signal?: AbortSignal; maxBuffer?: number },
) => Promise<string>;

export class GhCommentError extends Error {
  constructor(
    message: string,
    readonly uncertain = false,
  ) {
    super(message);
  }
}

const CHECK_CONTEXTS: string = `statusCheckRollup { contexts(first: 100) { nodes {
            __typename
            ... on CheckRun {
              name status conclusion
              checkSuite {
                branch { prefix name repository { id } }
                workflowRun { url event runNumber workflow { id } }
              }
            }
            ... on StatusContext { context state }
          } } }`;

const PR_QUERY: string = `query($owner: String!, $name: String!, $number: Int!, $previousOid: GitObjectID, $hasPrevious: Boolean!) {
  repository(owner: $owner, name: $name) {
    previous: object(oid: $previousOid) @include(if: $hasPrevious) { ... on Commit { oid ${CHECK_CONTEXTS} } }
    pullRequest(number: $number) {
      title url state isDraft additions deletions changedFiles body
      author { login }
      headRefOid baseRefOid
      comments { totalCount }
      reviewThreads(first: 100) {
        nodes {
          isResolved isOutdated path line
          comments(first: ${MAX_THREAD_COMMENTS}) { totalCount nodes { author { login } body } }
        }
      }
      commits(last: 1) {
        nodes { commit {
          oid
          author { name user { login } }
          ${CHECK_CONTEXTS}
        } }
      }
    }
  }
}`;

/** Flags whose next argument is a value; only `-f`/`-F` fields named in `SHOWN_FIELDS` are logged. */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  "-f",
  "-F",
  "-H",
  "--jq",
  "--repo",
  "-q",
  "--hostname",
  "--input",
]);
const SHOWN_FIELDS: ReadonlySet<string> = new Set(["owner", "name", "number"]);

/**
 * Summarizes `gh` arguments for the log without queries, headers, or other long values.
 *
 * @param args Arguments passed to `gh`.
 * @returns Positional arguments plus `--repo` and the owner/name/number query fields, e.g.
 *   `api graphql owner=o name=r number=7`.
 */
export function summarizeGhArgs(args: readonly string[]): string {
  const parts: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg: string = args[index];
    if (VALUE_FLAGS.has(arg)) {
      const value: string = args[index + 1] ?? "";
      index += 1;
      if (arg === "--repo") parts.push(`--repo ${value}`);
      else if ((arg === "-f" || arg === "-F") && SHOWN_FIELDS.has(value.split("=")[0])) parts.push(value);
    } else if (!arg.startsWith("-")) {
      parts.push(arg);
    }
  }
  return parts.join(" ");
}

/**
 * Creates a runner that executes a `gh` binary.
 *
 * @param executable Path to `gh`, or `gh` to find it on PATH.
 * @returns A runner that keeps private request input out of logs and error messages.
 */
export function ghRunner(executable: string = "gh"): GhRunner {
  return (args, input, options): Promise<string> =>
    new Promise((resolve, reject) => {
      const started: number = Date.now();
      const summary: string = summarizeGhArgs(args);
      const child = execFile(
        executable,
        args,
        { maxBuffer: 64 * 1024 * 1024, ...options },
        (error, stdout, stderr) => {
          if (options?.signal?.aborted) {
            reject(options.signal.reason);
            return;
          }
          if (error) {
            const failure =
              input === undefined
                ? new Error(
                    `gh ${args[0]} failed: ${ghErrorDetail(stderr) || error.code || error.signal || "unknown error"}`,
                  )
                : commentError(error, stderr);
            log.warn("gh", `gh ${summary} failed after ${elapsed(started)}: ${failure.message}`);
            reject(failure);
          } else {
            log.info("gh", `gh ${summary} (${elapsed(started)})`);
            resolve(stdout);
          }
        },
      );
      if (input !== undefined) {
        // The execFile callback reports failure if gh exits before reading the request.
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(input);
      }
    });
}

function commentError(error: ExecFileException, stderr: string): GhCommentError {
  if (error.code === "ENOENT" || error.code === "EACCES") {
    return new GhCommentError(`Could not run gh (${error.code}).`);
  }
  const status = Number(stderr.match(/^gh: [^\r\n]*\(HTTP (\d{3})\)\s*$/m)?.[1]);
  if (status === 401 || /^To get started with GitHub CLI, please run:\s+gh auth login/m.test(stderr)) {
    return new GhCommentError("Sign in to GitHub with gh auth login.");
  }
  if (status === 422) {
    return new GhCommentError("GitHub rejected the comment (HTTP 422). Check the comment and its target.");
  }
  if (status >= 400 && status < 500 && status !== 408) {
    return new GhCommentError(`GitHub rejected the comment (HTTP ${status}).`);
  }
  return new GhCommentError(COMMENT_OUTCOME_UNKNOWN, true);
}

export type Json = Record<string, unknown>;

export function obj(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

function nodes(value: unknown): Json[] {
  const list: unknown = obj(value).nodes;
  return Array.isArray(list) ? list.map(obj) : [];
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}… (truncated)`;
}

function checkNodes(commit: Json): Json[] {
  return nodes(obj(commit.statusCheckRollup).contexts);
}

function workflowOf(
  node: Json,
): { workflowId: string; event: string; runNumber: number; url: string } | undefined {
  const run = obj(obj(node.checkSuite).workflowRun);
  const workflowId = text(obj(run.workflow).id);
  const event = text(run.event);
  const url = text(run.url);
  if (!workflowId || !event || typeof run.runNumber !== "number") return undefined;
  return { workflowId, event, url, runNumber: run.runNumber };
}

function workflowRef(repository: string, prefix: string, name: string): string {
  return repository && prefix && name ? JSON.stringify([repository, prefix + name]) : "";
}

function checkRef(node: Json): string {
  const branch = obj(obj(node.checkSuite).branch);
  return workflowRef(text(obj(branch.repository).id), text(branch.prefix), text(branch.name));
}

interface WorkflowRunInfo {
  pullRequestId: number;
  cancelled: boolean;
}

function hasMultiplePullRequestRuns(commit: Json): boolean {
  const firstRun = new Map<string, number>();
  for (const node of checkNodes(commit)) {
    const run = workflowOf(node);
    if (!run || !run.url || !isPullRequestWorkflow(run.event)) continue;
    const key = JSON.stringify([run.workflowId, run.event]);
    const first = firstRun.get(key);
    if (first !== undefined && first !== run.runNumber) return true;
    firstRun.set(key, run.runNumber);
  }
  return false;
}

function checkContexts(commit: Json, workflowRuns: ReadonlyMap<string, WorkflowRunInfo>): CheckContext[] {
  return checkNodes(commit).map((node): CheckContext => {
    if (node.__typename === "StatusContext") {
      return { kind: "StatusContext", name: text(node.context), state: text(node.state) };
    }
    const run = workflowOf(node);
    const ref = checkRef(node);
    const info = run && workflowRuns.get(run.url);
    return {
      kind: "CheckRun",
      name: text(node.name),
      status: text(node.status),
      conclusion: typeof node.conclusion === "string" ? node.conclusion : null,
      ...(run && {
        workflowRun: {
          workflowId: run.workflowId,
          event: run.event,
          runNumber: run.runNumber,
          ref,
          pullRequestId: info?.pullRequestId,
          cancelled: info?.cancelled,
        },
      }),
    };
  });
}

/**
 * Converts the GraphQL PR query response into a snapshot.
 *
 * @param response Parsed JSON from `gh api graphql` with `PR_QUERY`.
 * @param reviewerLogin Login whose threads are counted (case-insensitive).
 * @param workflowRuns Confirmed PR associations and cancellation status keyed by workflow run URL.
 * @returns The snapshot.
 * @throws Error when the response has no pull request.
 */
export function parsePrResponse(
  response: unknown,
  reviewerLogin: string,
  workflowRuns: ReadonlyMap<string, WorkflowRunInfo> = new Map(),
): PrSnapshot {
  const repository: Json = obj(obj(obj(response).data).repository);
  const pr: Json = obj(repository.pullRequest);
  if (!pr.url) throw new Error("GitHub returned no pull request (check the number and your gh access).");
  const rawState: string = text(pr.state);
  const state: PrState =
    rawState === "MERGED" ? "merged" : rawState === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open";
  const reviewer: string = reviewerLogin.toLowerCase();
  let reviewerThreads: number = 0;
  let reviewerThreadsUnresolved: number = 0;
  let reviewComments: number = 0;
  const reviewerThreadDetails: ReviewThread[] = [];
  for (const thread of nodes(pr.reviewThreads)) {
    const comments: Json = obj(thread.comments);
    reviewComments += Number(comments.totalCount ?? 0);
    const starter: string = text(obj(nodes(comments)[0]?.author).login).toLowerCase();
    if (reviewer !== "" && starter === reviewer) {
      reviewerThreads += 1;
      if (!thread.isResolved) reviewerThreadsUnresolved += 1;
      reviewerThreadDetails.push({
        path: text(thread.path),
        line: typeof thread.line === "number" ? thread.line : null,
        isResolved: thread.isResolved === true,
        isOutdated: thread.isOutdated === true,
        comments: nodes(comments).map((comment: Json) => ({
          author: text(obj(comment.author).login),
          body: clip(text(comment.body), MAX_COMMENT_CHARS),
        })),
      });
    }
  }
  const commit: Json = obj(nodes(pr.commits)[0]?.commit);
  const commitAuthor: Json = obj(commit.author);
  return {
    title: text(pr.title),
    url: text(pr.url),
    author: text(obj(pr.author).login),
    state,
    headSha: text(pr.headRefOid) || text(commit.oid),
    baseSha: text(pr.baseRefOid),
    headAuthor: text(obj(commitAuthor.user).login) || text(commitAuthor.name),
    ci: rollUpCi(checkContexts(commit, workflowRuns)),
    previousHeadCi: repository.previous
      ? rollUpCi(checkContexts(obj(repository.previous), workflowRuns))
      : null,
    reviewerThreads,
    reviewerThreadsUnresolved,
    commentCount: Number(obj(pr.comments).totalCount ?? 0) + reviewComments,
    changedFiles: Number(pr.changedFiles ?? 0),
    additions: Number(pr.additions ?? 0),
    deletions: Number(pr.deletions ?? 0),
    body: clip(text(pr.body), MAX_BODY_CHARS),
    reviewerThreadDetails,
  };
}

/** GitHub access through the `gh` CLI and its existing authentication. */
export class GitHubCli implements GitHubAdapter {
  protected readonly run: GhRunner;
  private cachedLogin: string = "";

  /**
   * Creates an adapter.
   *
   * @param run Command runner; tests inject a stub.
   */
  constructor(run: GhRunner = ghRunner()) {
    this.run = (args, input, options) =>
      run(args[0] === "api" ? [...args, "--hostname", GITHUB_HOST] : args, input, options);
  }

  /** @inheritdoc */
  async fetchStack(repo: string, stackNumber: number): Promise<number[]> {
    const stdout: string = await this.run([
      "api",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      `repos/${repo}/stacks/${stackNumber}`,
    ]);
    const members: unknown = obj(JSON.parse(stdout)).pull_requests;
    if (!Array.isArray(members)) throw new Error("GitHub returned an invalid stack.");
    return members.map((member: unknown): number => {
      const number: unknown = obj(member).number;
      if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) {
        throw new Error("GitHub returned an invalid PR number in the stack.");
      }
      return number;
    });
  }

  /** @inheritdoc */
  async fetchPr(ref: PrRef, reviewerLogin: string, previousHeadSha?: string): Promise<PrSnapshot> {
    const response: unknown = await this.queryPr(ref, previousHeadSha);
    const repository = obj(obj(obj(response).data).repository);
    const pr = obj(repository.pullRequest);
    const head = obj(nodes(pr.commits)[0]?.commit);
    const previous = obj(repository.previous);
    const headRuns = this.workflowRunInfo(ref.repo, head);
    const [login, headRunInfo, previousRunInfo] = await Promise.all([
      reviewerLogin || this.viewerLogin(),
      headRuns,
      head.oid === previous.oid ? headRuns : this.workflowRunInfo(ref.repo, previous),
    ]);
    const snapshot = parsePrResponse(
      response,
      login,
      new Map([...(headRunInfo ?? []), ...(previousRunInfo ?? [])]),
    );
    if (previousRunInfo === null) {
      snapshot.previousHeadCi = null;
      snapshot.previousHeadCiUnavailable = true;
    }
    return snapshot;
  }

  /** Reads the PR with `PR_QUERY`, returning the response as `parsePrResponse` takes it. */
  protected async queryPr(ref: PrRef, previousHeadSha?: string): Promise<unknown> {
    const [owner, name] = ref.repo.split("/");
    const stdout: string = await this.run([
      "api",
      "graphql",
      "-f",
      `query=${PR_QUERY}`,
      // -f keeps owner/name as strings even when they look numeric; -F types the number.
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${ref.number}`,
      "-F",
      `hasPrevious=${previousHeadSha ? "true" : "false"}`,
      ...(previousHeadSha ? ["-f", `previousOid=${previousHeadSha}`] : []),
    ]);
    return JSON.parse(stdout);
  }

  private async workflowRunInfo(repo: string, commit: Json): Promise<Map<string, WorkflowRunInfo> | null> {
    const runs = new Map<string, WorkflowRunInfo>();
    const sha = text(commit.oid);
    if (!sha || !hasMultiplePullRequestRuns(commit)) return runs;
    try {
      const result = obj(
        JSON.parse(
          await this.run([
            "api",
            `repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`,
          ]),
        ),
      );
      for (const item of Array.isArray(result.workflow_runs) ? result.workflow_runs : []) {
        const run = obj(item);
        const url = text(run.html_url);
        if (!url || !isPullRequestWorkflow(text(run.event))) continue;
        // A branch or commit can match several PRs. Use only an explicit, single run association.
        const links = run.pull_requests;
        if (!Array.isArray(links) || links.length !== 1) continue;
        const id = obj(links[0]).id;
        if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
          runs.set(url, { pullRequestId: id, cancelled: run.conclusion === "cancelled" });
        }
      }
    } catch {
      log.warn("gh", `could not resolve workflow pull requests for ${repo}`);
      return null;
    }
    return runs;
  }

  /** @inheritdoc */
  fetchDiff(ref: PrRef): Promise<string> {
    return this.run(["pr", "diff", String(ref.number), "--repo", `${GITHUB_HOST}/${ref.repo}`]);
  }

  /** @inheritdoc */
  async fetchChangedFiles(ref: PrRef, headSha: string): Promise<ChangedFile[]> {
    const stdout: string = await this.listFiles(ref);
    const currentHead = await this.run(["api", `repos/${ref.repo}/pulls/${ref.number}`, "--jq", ".head.sha"]);
    if (currentHead.trim() !== headSha) throw new Error("The PR head changed while loading the diff.");
    return this.parseChangedFiles(stdout);
  }

  /** @inheritdoc */
  async fetchFilePaths(ref: PrRef, sha: string): Promise<string[]> {
    const stdout = await this.run([
      "api",
      `repos/${ref.repo}/git/trees/${sha}?recursive=1`,
      "--jq",
      '.tree[] | select(.type == "blob") | .path | @json',
    ]);
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => text(JSON.parse(line)));
  }

  /** @inheritdoc */
  fetchFile(ref: PrRef, sha: string, path: string): Promise<string> {
    return this.run(
      [
        "api",
        "-H",
        "Accept: application/vnd.github.raw+json",
        `repos/${ref.repo}/contents/${encodePath(path)}?ref=${sha}`,
      ],
      undefined,
      { maxBuffer: MAX_VIEWED_FILE_BYTES },
    );
  }

  /** Lists every changed file, one `FILE_FIELDS` JSON object per line. */
  protected listFiles(ref: PrRef): Promise<string> {
    return this.run([
      "api",
      "--paginate",
      `repos/${ref.repo}/pulls/${ref.number}/files?per_page=${FILES_PER_PAGE}`,
      "--jq",
      FILE_FIELDS,
    ]);
  }

  private parseChangedFiles(stdout: string): ChangedFile[] {
    return stdout
      .split("\n")
      .filter((line: string) => line.trim() !== "")
      .map((line: string): ChangedFile => {
        const file: Json = obj(JSON.parse(line));
        return {
          path: text(file.filename),
          status: text(file.status),
          patch: text(file.patch),
          ...(typeof file.sha === "string" && file.sha && { blobSha: file.sha }),
          ...(typeof file.previous_filename === "string" && { previousPath: file.previous_filename }),
          ...(typeof file.additions === "number" && { additions: file.additions }),
          ...(typeof file.deletions === "number" && { deletions: file.deletions }),
        };
      });
  }

  /** @inheritdoc */
  async fetchDiffFromFiles(
    ref: PrRef,
    revision: Pick<PrSnapshot, "headSha" | "baseSha" | "changedFiles">,
    maxApiCalls: number,
    signal?: AbortSignal,
  ): Promise<ReviewPatch> {
    const { headSha, baseSha, changedFiles } = revision;
    let remaining = maxApiCalls;
    const api = (endpoint: string, ...args: string[]): Promise<string> => {
      signal?.throwIfAborted();
      remaining--;
      return this.run(["api", endpoint, ...args], undefined, {
        signal,
        ...(endpoint.includes("/git/blobs/") && { maxBuffer: MAX_RECONSTRUCTED_BLOB_RESPONSE }),
      });
    };
    const files: ChangedFile[] = [];
    const notes = [
      "# GitHub serves these file-list pages from the live PR. Follow-ups refresh whole-PR coverage.",
    ];
    let patchBytes = 0;
    let byteLimitHit = false;
    const keepPatch = (file: ChangedFile, patch: string): boolean => {
      const total = patchBytes - Buffer.byteLength(file.patch) + Buffer.byteLength(patch);
      if (total > MAX_RECONSTRUCTED_HUNK_BYTES) {
        byteLimitHit = true;
        return false;
      }
      patchBytes = total;
      file.patch = patch;
      return true;
    };
    const endpoint = `repos/${ref.repo}/pulls/${ref.number}/files?per_page=${FILES_PER_PAGE}`;
    for (let page = 1; remaining > 0; page++) {
      let batch: ChangedFile[];
      try {
        batch = this.parseChangedFiles(await api(`${endpoint}&page=${page}`, "--jq", FILE_FIELDS));
      } catch (error) {
        signal?.throwIfAborted();
        if (page === 1) throw error;
        notes.push(`# GitHub's file list stopped at page ${page}.`);
        break;
      }
      for (const file of batch) {
        const patch = file.patch;
        file.patch = "";
        keepPatch(file, patch);
        files.push(file);
      }
      if (batch.length < FILES_PER_PAGE || files.length >= Math.min(changedFiles, MAX_LISTED_FILES)) break;
    }
    let capped = remaining === 0 && files.length < changedFiles;
    const incomplete = files.filter((file) => (file.additions || file.deletions) && !hasAllHunks(file));
    let baseBlobs = new Map<string, string>();
    if (incomplete.some((file) => file.status !== "added") && baseSha) {
      if (remaining >= 3) {
        try {
          const mergeBase = (
            await api(`repos/${ref.repo}/compare/${baseSha}...${headSha}`, "--jq", ".merge_base_commit.sha")
          ).trim();
          if (/^[a-f0-9]{40}$/.test(mergeBase)) {
            const tree = await api(
              `repos/${ref.repo}/git/trees/${mergeBase}?recursive=1`,
              "--jq",
              '.tree[] | select(.type == "blob") | {path,sha}',
            );
            baseBlobs = new Map(
              tree
                .split("\n")
                .filter(Boolean)
                .map((line) => {
                  const entry = obj(JSON.parse(line));
                  return [text(entry.path), text(entry.sha)];
                }),
            );
          }
        } catch {
          signal?.throwIfAborted();
          log.warn("gh", `could not resolve base file objects for ${ref.repo}#${ref.number}`);
        }
      } else {
        capped = true;
      }
    }
    const read = async (sha: string): Promise<string> => {
      const encoded = await api(`repos/${ref.repo}/git/blobs/${sha}`, "--jq", ".content");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.from(encoded, "base64"),
      );
    };
    for (const file of incomplete) {
      const beforeSha = file.status === "added" ? "" : baseBlobs.get(file.previousPath || file.path);
      const afterSha = file.status === "removed" ? "" : file.blobSha;
      const needed = Number(file.status !== "added") + Number(file.status !== "removed");
      if (remaining < needed) {
        capped = true;
        continue;
      }
      if (
        beforeSha === undefined ||
        afterSha === undefined ||
        [beforeSha, afterSha].some((sha) => sha && !/^[a-f0-9]{40}$/.test(sha))
      )
        continue;
      try {
        const before = beforeSha ? await read(beforeSha) : "";
        const after = afterSha ? await read(afterSha) : "";
        const patch = await diffFileContents(before, after, signal);
        if (patch && keepPatch(file, patch)) {
          // A locally generated diff can group edits differently from GitHub's diff.
          delete file.additions;
          delete file.deletions;
        }
      } catch {
        signal?.throwIfAborted();
        // Keep the per-file response when GitHub cannot supply the underlying blob.
      }
    }
    signal?.throwIfAborted();
    if (capped) notes.push(`# Patch reconstruction was limited to ${maxApiCalls} GitHub API calls.`);
    if (byteLimitHit)
      notes.push("# Some hunks were omitted to keep the reconstructed patch within its size limit.");
    return {
      patch: [...notes, patchFromFiles(files, changedFiles)].join("\n"),
      incomplete: true,
    };
  }

  /** @inheritdoc */
  fetchCompareDiff(ref: PrRef, baseSha: string, headSha: string): Promise<string> {
    return this.run([
      "api",
      "-H",
      "Accept: application/vnd.github.diff",
      `repos/${ref.repo}/compare/${baseSha}...${headSha}`,
    ]);
  }

  /** @inheritdoc */
  async postComment(ref: PrRef, body: string, location?: CommentLocation): Promise<void> {
    const payload: Json = { body };
    if (location) {
      const { file, line, endLine, headSha } = location;
      Object.assign(payload, { commit_id: headSha, path: file, line: endLine ?? line, side: "RIGHT" });
      if (endLine !== undefined && endLine > line) {
        Object.assign(payload, { start_line: line, start_side: "RIGHT" });
      }
    }
    const endpoint = `repos/${ref.repo}/${location ? "pulls" : "issues"}/${ref.number}/comments`;
    await this.run(["api", endpoint, "--method=POST", "--input", "-", "--silent"], JSON.stringify(payload));
  }

  /**
   * Uses the compare API: a status other than "ahead" means the old commit is not an ancestor of
   * the new head (rebase or force push), and a commit with several parents means a merge such as
   * "Update branch" pulled in base-branch changes. Either way the compare patch would not be a
   * PR-only increment. An unreachable old commit (compare fails) is treated the same way.
   */
  async checkIncrement(ref: PrRef, baseSha: string, headSha: string): Promise<IncrementCheck> {
    let stdout: string;
    try {
      stdout = await this.run([
        "api",
        `repos/${ref.repo}/compare/${baseSha}...${headSha}`,
        "--jq",
        "{status: .status, merges: ([.commits[] | select((.parents | length) > 1)] | length)}",
      ]);
    } catch {
      return { linear: false, reason: "the previously reviewed commit is no longer reachable" };
    }
    const result: Json = obj(JSON.parse(stdout));
    if (result.status !== "ahead") {
      return { linear: false, reason: "history was rewritten (rebase or force push)" };
    }
    if (Number(result.merges ?? 0) > 0) {
      return { linear: false, reason: "the range contains a merge commit (base branch merged in)" };
    }
    return { linear: true, reason: "" };
  }

  /** @inheritdoc */
  async viewerLogin(): Promise<string> {
    if (!this.cachedLogin) {
      this.cachedLogin = (await this.run(["api", "user", "--jq", ".login"])).trim();
    }
    return this.cachedLogin;
  }

  /**
   * Failures that do not look like a credentials or missing-binary problem (for example a network
   * error while gh validates its token) report no problem, so a transient outage does not claim
   * the user is signed out.
   */
  async authStatus(): Promise<GhAuthStatus> {
    try {
      await this.checkAuth();
      return { problem: "none", detail: "" };
    } catch (error: unknown) {
      const message: string = error instanceof Error ? error.message : String(error);
      const problem: GhAuthProblem | undefined = classifyGhError(message);
      return problem ? { problem, detail: ghErrorDetail(message) } : { problem: "none", detail: "" };
    }
  }

  /** Fails when `gh` cannot reach GitHub as a signed-in user. */
  protected async checkAuth(): Promise<void> {
    await this.run(["auth", "status", "--hostname", GITHUB_HOST]);
  }
}
