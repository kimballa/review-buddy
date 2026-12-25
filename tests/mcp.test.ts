import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createMcpServer } from "../src/main/mcp/mcpServer";
import { Store } from "../src/main/store";

it("reads PR-scoped saved findings and final responses while the app is writing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rb-mcp-"));
  const file = join(dir, "state.sqlite");
  const store = await Store.open(file);
  const server = createMcpServer(file);
  const client = new Client({ name: "test", version: "1" });
  try {
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(left);
    await client.connect(right);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "add_pr",
      "issue_response",
      "latest_analysis",
      "list_issues",
      "list_subagents",
      "respond_to_issue",
    ]);
    const key = "o/r#7";
    async function call(name: string, args: object = {}) {
      const response = await client.callTool({ name, arguments: { pr: "O/R#7", ...args } });
      expect(response.isError).toBeFalsy();
      const content = response.content as { text: string }[];
      return JSON.parse(content[0].text).result;
    }
    for (const number of [7, 8]) {
      const { key } = store.insertPr({ repo: "o/r", number, author: "", title: "", url: "", state: "open" });
      store.addMessage(key, "agent", "main" + number);
      store.createIssue(key, "User", { body: "issue" + number, status: "open", priority: "P10" });
    }
    store.addMessage(key, "agent", "latest");
    store.addMessage(key, "user", "private");
    store.addMessage(key, "agent", "card", { reviewerRequest: "pending" });
    store.addMessage(key, "agent", "old", { reviewer: "DB" });
    store.addMessage(key, "agent", "final", { reviewer: "DB", reviewHead: "old", reviewStatus: "completed" });
    store.addMessage(key, "reasoning", "private", { reviewer: "DB" });
    store.addMessage(key, "activity", "running", { reviewer: "Web", nativeThreadId: "child" });
    expect(await call("latest_analysis")).toEqual({
      status: "finished",
      result: { body: "latest", created_at: expect.any(String) },
    });
    store.addMessage("o/r#8", "system", "Codex could not run: no credits");
    expect(await call("latest_analysis", { pr: "o/r#8" })).toEqual({
      status: "error",
      error: "Codex could not run: no credits",
    });
    expect(await call("list_subagents", { includeReports: true })).toMatchObject([
      { reviewer: "DB", report: "final" },
      { reviewer: "Web", report: null },
    ]);
    store.addMessage(key, "agent", '```reviewbuddy-additional-reviewers\n{"reviewers":["DB"]}\n```', {
      reviewerRequest: "pending",
    });
    const report = async () => (await call("list_subagents", { includeReports: true }))[0];
    expect(await report()).toMatchObject({
      run_status: "pending",
      run_head_sha: null,
      report_head_sha: "old",
      report: "final",
    });
    for (const status of ["running", "failed"] as const) {
      store.addMessage(key, "activity", status, { reviewer: "DB", reviewHead: "new", reviewStatus: status });
      expect(await report()).toMatchObject({
        run_status: status,
        run_head_sha: "new",
        report_head_sha: "old",
        report: "final",
      });
    }
    store.addMessage(key, "agent", "updated", {
      reviewer: "DB",
      reviewHead: "new",
      reviewStatus: "completed",
    });
    expect(await report()).toMatchObject({
      run_status: "completed",
      run_head_sha: "new",
      report_head_sha: "new",
      report: "updated",
    });
    store.createIssue(key, "DB", { body: "important", status: "open", priority: "P2" });
    store.createIssue(key, "User", { body: "fixed", status: "resolved", priority: "P2" });
    store.createIssue(key, "User", { body: "other", status: "open" });
    expect(await call("list_issues", { openOnly: true, sortByPriority: "asc" })).toMatchObject([
      { body: "important" },
      { body: "issue7" },
      { body: "other" },
    ]);
    expect(await call("list_issues", { priority: "p2" })).toMatchObject([
      { body: "important" },
      { body: "fixed" },
    ]);
    store.stopTracking(key);
    for (const pr of [key, "chat:private", "7"])
      expect((await client.callTool({ name: "latest_analysis", arguments: { pr } })).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
