import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runCli } from "../src/core/cli/run";
import { resolveAppPaths } from "../src/core/paths";
import type { AppPaths } from "../src/core/paths";
import { lockReviewService } from "../src/core/reviewServiceLock";
import { Store } from "../src/core/store";

let root: string;
let paths: AppPaths;
let store: Store;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "rb-cli-"));
  paths = resolveAppPaths({ XDG_CONFIG_HOME: root, XDG_DATA_HOME: root }, root);
  store = await Store.open(paths.databaseFile);
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function addPr(repo: string, number: number, title = "A change"): string {
  return store.insertPr({ repo, number, author: "", title, url: "", state: "open" }).key;
}

const run = (...args: string[]) => runCli(args, { paths, daemonCommand: [], ghLogin: async () => "Octo" });

async function listed(...args: string[]): Promise<string[]> {
  const result = await run("issue", "list", "--json", ...args);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  return JSON.parse(result.stdout).map((issue: { body: string }) => issue.body);
}

it("lists open issues of tracked PRs by priority, and resolved ones with --all", async () => {
  const first = addPr("octo/tool", 2);
  const second = addPr("acme/widgets", 10);
  const dropped = addPr("acme/widgets", 11);
  store.createIssue(first, "User", { body: "unranked", status: "open" });
  store.createIssue(first, "User", { body: "urgent", status: "open", priority: "P0" });
  store.createIssue(first, "User", { body: "fixed", status: "resolved", priority: "P1" });
  store.createIssue(second, "User", { body: "other", status: "open", priority: "P2" });
  store.createIssue(dropped, "User", { body: "untracked", status: "open" });
  store.stopTracking(dropped);

  expect(await listed()).toEqual(["other", "urgent", "unranked"]);
  expect(await listed("--all")).toEqual(["other", "urgent", "fixed", "unranked"]);
  expect(await listed("--pr", "tool#2")).toEqual(["urgent", "unranked"]);
  writeFileSync(paths.configFile, 'default_repo = "acme/widgets"\n');
  expect(await listed("--pr", "10")).toEqual(["other"]);
  expect(await run("issue", "list", "--pr", "11")).toMatchObject({
    code: 1,
    stderr: "review-buddy: acme/widgets#11 is not tracked in ReviewBuddy.\n",
  });
});

it("leaves out PRs in Done unless --all or --pr names one", async () => {
  const done = addPr("o/r", 1);
  store.createIssue(done, "User", { body: "merged", status: "open" });
  store.movePr(done, "done", 0);

  expect(await listed()).toEqual([]);
  expect(await listed("--all")).toEqual(["merged"]);
  expect(await listed("--pr", "o/r#1")).toEqual(["merged"]);
});

it("formats issues for reading and strips terminal control characters", async () => {
  const key = addPr("o/r", 7, "Retry \u001b[31muploads");
  store.createIssue(key, "Security Reviewer", {
    body: "word ".repeat(30) + "\u001b]0;title\u0007\n```\n" + "x ".repeat(60) + "\n```",
    status: "open",
    priority: "P1",
    file: "src/a.ts",
    line: 3,
    endLine: 9,
  });
  const { stdout } = await run("issue", "list");
  expect(stdout).toContain("o/r#7  Retry [31muploads\n");
  expect(stdout).not.toContain("\u001b");
  expect(stdout).toMatch(/ {2}\S+ {2}P1 {2}src\/a\.ts:3-9\n/);
  expect(stdout).toContain("— Security Reviewer\n\n1 open issue on 1 pull request.\n");
  const lines = stdout.split("\n");
  expect(lines.filter((line) => line.includes("word")).every((line) => line.length <= 100)).toBe(true);
  expect(lines).toContain("      " + "x ".repeat(60).trimEnd());
});

it("wraps text whose indent is wider than the terminal", async () => {
  const key = addPr("o/r", 1);
  const body = [
    "head",
    " ".repeat(150) + "deep code here",
    " ".repeat(150) + ".",
    "\t".repeat(90) + "- item",
  ];
  store.createIssue(key, "User", { body: body.join("\n"), status: "open" });
  const { stdout } = await run("issue", "list");
  expect(stdout).toMatch(/head\n +deep code here\n +\.\n +- item\n/);
  expect(stdout.split("\n").every((line) => line.length <= 100)).toBe(true);
});

it("reads the saved turn while the service is still starting", async () => {
  const key = addPr("o/r", 1);
  store.addMessage(key, "agent", "Done");
  const lock = lockReviewService(paths.databaseFile)!;
  try {
    const { stdout } = await run("pr", "latest", "o/r#1", "--json");
    expect(JSON.parse(stdout)).toMatchObject({ status: "finished", result: { body: "Done" } });
  } finally {
    lock.close();
  }
});

it("shows a PR's recommendation, issue counts, and latest reply", async () => {
  const key = addPr("o/r", 1);
  const classification = (recommendation: string, reason: string) =>
    "```reviewbuddy-classification\n" +
    JSON.stringify({ section: "needsReview", tag: "", recommendation, reason, summary: "" }) +
    "\n```";
  const latest = async () => JSON.parse((await run("pr", "latest", "o/r#1", "--json")).stdout);
  expect(await latest()).toEqual({ status: "error" });
  store.setFirstLookPending(key, true);
  expect(await latest()).toEqual({ status: "in progress" });
  store.setTurnsPaused(key, true);
  expect(await latest()).toEqual({ status: "error", error: "Stopped by you." });
  store.setTurnsPaused(key, false);
  store.addMessage(key, "system", "Codex could not run: no credits");
  expect(await latest()).toEqual({ status: "error", error: "Codex could not run: no credits" });
  store.setFirstLookPending(key, false);
  expect((await run("pr", "status", "o/r#1")).stdout).toMatch(/Recommendation: none yet/);

  store.addMessage(key, "agent", "First look\n\n" + classification("reject", "Breaks billing."));
  store.addMessage(key, "agent", "Answering your question.");
  store.addMessage(key, "agent", "A specialist report", { reviewer: "DB" });
  store.createIssue(key, "User", { body: "a", status: "open" });
  store.createIssue(key, "User", { body: "b", status: "resolved" });
  const status = JSON.parse((await run("pr", "status", "o/r#1", "--json")).stdout);
  expect(status).toMatchObject({
    recommendation: "reject",
    reason: "Breaks billing.",
    issues: { open: 1, closed: 1 },
  });
  expect((await run("pr", "latest", "o/r#1")).stdout).toMatch(/\n\nAnswering your question\.\n$/);

  const result = { body: "Answering your question.", created_at: expect.any(String) };
  // A specialist's failure is not the turn's.
  store.addMessage(key, "system", "DB could not run.");
  expect(await latest()).toEqual({ status: "finished", result });
  store.addMessage(key, "system", "No such skill. This batch was not sent. Edit and resend your request.");
  expect(await latest()).toMatchObject({ status: "error", error: expect.stringMatching(/^No such skill/) });
  store.addMessage(key, "system", "Codex could not run: no credits");
  expect(await latest()).toMatchObject({ status: "error" });

  store.movePr(key, "done", 0);
  expect((await run("pr", "list")).stdout).toBe("No tracked pull requests outside Done.\n");
  expect((await run("pr", "list", "--all")).stdout).toMatch(
    /^Done\n {2}o\/r#1 .*\n {6}Reject · 1 open issue\n/,
  );
  expect(await run("pr", "status", "o/r#2")).toMatchObject({ code: 1 });
});

it("reports service state and errors as JSON", async () => {
  const json = async (...args: string[]) => {
    const { code, stdout, stderr } = await run(...args, "--json");
    expect(stderr).toBe("");
    return { code, output: JSON.parse(stdout) };
  };
  expect(await json("status")).toEqual({ code: 0, output: { status: "stopped" } });
  expect(await json("stop")).toEqual({ code: 0, output: { status: "stopped", changed: false } });
  const lock = lockReviewService(paths.databaseFile)!;
  lock.setReady();
  expect(await json("status")).toEqual({ code: 0, output: { status: "running" } });
  expect(await json("start")).toEqual({ code: 0, output: { status: "running", changed: false } });
  lock.close();
  expect(await json("pr", "status", "o/r#1")).toEqual({
    code: 1,
    output: { error: "o/r#1 is not tracked in ReviewBuddy." },
  });
  expect(await json("pr", "drop")).toMatchObject({
    code: 2,
    output: { error: expect.stringMatching(/one argument/) },
  });
  expect(await json("status", "--nope")).toMatchObject({ code: 2 });
});

it("starts with -X overrides only when they are valid and can take effect", async () => {
  expect(await run("start", "-X:nope=1")).toMatchObject({ code: 2 });
  expect(await run("start", "-X:theme=neon")).toMatchObject({ code: 2 });
  expect(await run("status", "-X:theme=dark")).toMatchObject({
    code: 2,
    stderr: expect.stringContaining("status does not take -X"),
  });
  expect(await run("-X:theme=dark")).toMatchObject({ code: 2 });
  const lock = lockReviewService(paths.databaseFile)!;
  lock.setReady();
  try {
    expect(await run("start", "-X:theme=dark")).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("already running"),
    });
  } finally {
    lock.close();
  }
});

it("starts with a --config file only when it is valid and can take effect", async () => {
  const file = join(root, "overrides.toml");
  const start = (text: string, ...args: string[]) => {
    writeFileSync(file, text);
    return run("start", "--config", file, ...args);
  };
  const rejected = (message: string) => ({ code: 2, stderr: expect.stringContaining(message) });
  expect(await start("nope = 1")).toMatchObject(rejected(`--config ${file}: nope is not a config setting`));
  expect(await start('theme = "neon"')).toMatchObject(rejected("Invalid value for theme"));
  expect(await run("start", "--config", join(root, "none"))).toMatchObject(rejected("ENOENT"));
  expect(await start("", "--config", file)).toMatchObject(rejected("one --config"));
  expect(await run("status", "--config", file)).toMatchObject(rejected("status does not take --config"));
  const lock = lockReviewService(paths.databaseFile)!;
  lock.setReady();
  try {
    // -X wins over the file, so its valid value replaces the invalid one.
    expect(await start('theme = "neon"', "-X:theme=dark")).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("already running"),
    });
  } finally {
    lock.close();
  }
});

it("says when there is nothing to list", async () => {
  expect((await run("issue", "list")).stdout).toBe("No open issues.\n");
  expect((await run("issue", "list", "--json")).stdout).toBe("[]\n");
});

it("explains a bare number without default_repo", async () => {
  const result = await run("issue", "list", "--pr", "5");
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("default_repo is not configured");
});

it("prefers reviewer_login as your username, and reports a gh failure", async () => {
  addPr("me/tool", 1);
  writeFileSync(paths.configFile, 'reviewer_login = "me"\n');
  expect(await listed("--pr", "tool#1")).toEqual([]);
  rmSync(paths.configFile);
  const result = await runCli(["issue", "list", "--pr", "tool#1"], {
    paths,
    daemonCommand: [],
    ghLogin: async () => Promise.reject(new Error("signed out")),
  });
  expect(result.stderr).toContain("gh auth login");
});

it("does not create a database that is missing", async () => {
  const missing = resolveAppPaths({ XDG_DATA_HOME: join(root, "none") }, root);
  const result = await runCli(["issue", "list"], { paths: missing, daemonCommand: [] });
  expect(result.stderr).toContain("No ReviewBuddy data");
});

it("reports wrong usage", async () => {
  expect(await run("--help")).toMatchObject({ code: 0 });
  expect(await run("issue", "drop")).toMatchObject({ code: 2 });
  expect(await run("issue", "list", "--bogus")).toMatchObject({ code: 2 });
  expect(await run("issue", "list", "--pr")).toMatchObject({ code: 2 });
  expect(await run("pr", "drop")).toMatchObject({ code: 2 });
  expect(await run("pr", "drop", "1", "2")).toMatchObject({ code: 2 });
  expect(await run("pr", "drop", "1", "--all")).toMatchObject({ code: 2 });
  expect(await run("issue", "add", "No PR")).toMatchObject({ code: 2 });
  expect(await run("issue", "close", "C-3")).toMatchObject({ code: 2 });
});
