import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createMcpServer } from "../src/main/mcpServer";
import { Store } from "../src/main/store";

it("exposes only PR-scoped saved findings and final responses while the app is writing", async () => {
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
      "latest_analysis",
      "list_issues",
      "list_subagents",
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
    store.addMessage(key, "agent", "final", { reviewer: "DB" });
    store.addMessage(key, "reasoning", "private", { reviewer: "DB" });
    store.addMessage(key, "activity", "running", { reviewer: "Web", nativeThreadId: "child" });
    expect(await call("latest_analysis")).toMatchObject({ body: "latest" });
    expect(await call("list_subagents", { includeReports: true })).toMatchObject([
      { reviewer: "DB", report: "final" },
      { reviewer: "Web", report: null },
    ]);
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
