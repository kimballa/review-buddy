import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CodexAgent } from "../src/main/agents/codexAgent";
import type { NativeReviewerEvent } from "../src/main/agents/agent";
import { parseConfig } from "../src/main/config";

it("observes native child activity and keeps the parent result separate", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-app-server-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const { createInterface } = require("node:readline");
    const assert = require("node:assert/strict");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const event = (method, params) => send({ method, params });
    assert(process.argv.includes("sandbox_workspace_write.network_access=false"));
    createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      if (method === "initialize") send({ id, result: {} });
      if (method === "thread/start") {
        assert.equal(params.sandbox, "read-only");
        assert.equal(params.approvalPolicy, "never");
        assert.equal(params.model, "fake-model");
        send({ id, result: { thread: { id: "parent" } } });
      }
      if (method === "thread/resume") {
        assert.equal(params.threadId, "child");
        send({ id, result: { thread: { id: "child" } } });
        event("item/completed", { threadId: "child", item: { type: "agentMessage", text: "Child reply" } });
        event("turn/completed", { threadId: "child", turn: { id: "child-turn", status: "completed" } });
        event("turn/completed", { threadId: "parent", turn: { id: "older-turn", status: "completed" } });
        event("item/completed", { threadId: "parent", turnId: "parent-turn", item: { type: "agentMessage", text: "Main reply" } });
        event("turn/completed", { threadId: "parent", turn: { id: "parent-turn", status: "completed" } });
      }
      if (method === "turn/start") {
        assert.equal(params.threadId, "parent");
        assert.deepEqual(params.outputSchema.properties.reviewers.items.enum, ["Docs"]);
        send({ id, result: { turn: { id: "parent-turn" } } });
        event("thread/started", { thread: { id: "child", parentThreadId: "parent", agentNickname: "Docs" } });
        event("thread/started", { thread: { id: "unknown", parentThreadId: "unrelated" } });
      }
    });
  `,
  );
  const agent = new CodexAgent(parseConfig('model = "fake-model"').agent, cwd, process.execPath);
  try {
    const events: NativeReviewerEvent[] = [];
    const reply = await agent.runTurn(
      {
        prKey: "o/r#7",
        threadId: "",
        history: [],
        reviewerNames: ["Docs"],
        onNativeReviewer: (event) => events.push(event),
      },
      "Review",
    );
    expect(reply).toEqual({ threadId: "parent", text: "Main reply" });
    expect(events).toEqual([
      { threadId: "child", name: "Docs", status: "Running" },
      { threadId: "child", text: "Child reply" },
      { threadId: "child", status: "Complete" },
    ]);
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
