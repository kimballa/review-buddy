import {
  realpathSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexAgent } from "../src/main/agents/codexAgent";
import type { AgentConversation, AgentToolCall, NativeReviewerEvent } from "../src/main/agents/agent";
import {
  PermissionTimeoutError,
  ReviewStopTimeoutError,
  ReviewThreadBusyError,
  USER_STOPPED_TURN,
} from "../src/main/agents/agent";
import { areEnabledSkillReads } from "../src/main/agents/codexPermissions";
import { parseConfig } from "../src/main/config";
import { Store } from "../src/main/store";
import { MAX_TOOL_PAYLOAD_BYTES } from "../src/main/toolPayload";
import { TurnQueue } from "../src/main/turnQueue";

function nativeAgentPolicyReplies(reply = "(id, result) => send({ id, result })"): string {
  return `
    if (method === "config/read" && params.includeLayers === false) {
      return (${reply})(id, { config: { agents: { enabled: false } } });
    }
    if (method === "experimentalFeature/list") {
      return (${reply})(id, { data: [
        { name: "multi_agent", enabled: false },
        { name: "multi_agent_v2", enabled: false },
      ] });
    }
  `;
}

it.each([0, 2])("applies a tool call limit of %i without resuming an isolated turn", async (limit) => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-tool-limit-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const assert = require("node:assert/strict");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const event = (method, params) => send({method, params});
    const noTools = ${limit === 0};
    const finish = (status) => event("turn/completed", {threadId: "review", turn: {id: "turn", status}});
    require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params, result} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
      if (method === "thread/resume") assert.fail("An isolated turn must start fresh");
      if (method === "thread/start") {
        if (noTools) {
          assert.equal(params.ephemeral, true);
          assert.equal(params.isolatedDynamicTools, true);
          assert.deepEqual(params.dynamicTools, []);
          assert.deepEqual(params.environments, []);
          send({id, result: {thread: {id: "review"}, isolatedDynamicTools: true}});
        } else send({id, result: {
          thread: {id: "review"}, activePermissionProfile: {id: params.permissions}, approvalsReviewer: "user",
        }});
      }
      if (method === "turn/start") {
        send({id, result: {turn: {id: "turn"}}});
        event("turn/started", {threadId: "review", turn: {id: "turn"}});
        if (noTools) {
          assert(params.input.every((item) => item.type === "text"));
          event("item/completed", {threadId: "review", turnId: "turn", item: {type: "agentMessage", text: "Done"}});
          finish("completed");
          return;
        }
        const shell = {threadId: "review", turnId: "turn", item: {type: "commandExecution", id: "shell"}};
        event("item/started", shell);
        event("item/completed", shell);
        send({id: "tool", method: "item/tool/call", params: {threadId: "review", turnId: "turn", tool: "ListIssues"}});
      }
      if (id === "tool") {
        assert.equal(result.success, true);
        event("item/started", {threadId: "review", turnId: "turn", item: {type: "mcpToolCall", id: "extra"}});
      }
      if (method === "turn/interrupt") {
        send({id, result: {}});
        finish("interrupted");
      }
      if (method === "thread/unsubscribe") send({id, result: {}});
    });
  `,
  );
  const config = parseConfig(`[agent]\nmax_tool_calls=${limit}`);
  const agent = new CodexAgent(config.agent, cwd, process.execPath);
  const call = vi.fn(async () => []);
  try {
    const result = agent.runTurn(
      {
        prKey: "o/r#7",
        threadId: limit === 0 ? "previous-thread" : "",
        history: [],
        tools: { specs: [{ name: "ListIssues", description: "", inputSchema: {} }], call },
      },
      "Review this patch.",
    );
    if (limit === 0) {
      await expect(result).resolves.toEqual({ text: "Done", threadId: "" });
      expect(call).not.toHaveBeenCalled();
    } else {
      await expect(result).rejects.toThrow("tool call limit of 2");
      expect(call).toHaveBeenCalledTimes(1);
    }
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("confirms a repeated Codex archive or restore against the saved rollout", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-codex-archive-"));
  const archivedPath = join(cwd, "archived_sessions", "rollout.jsonl");
  const activePath = join(cwd, "sessions", "2026", "12", "20", "rollout.jsonl");
  mkdirSync(join(cwd, "archived_sessions"));
  mkdirSync(join(cwd, "sessions", "2026", "12", "20"), { recursive: true });
  writeFileSync(archivedPath, "");
  writeFileSync(activePath + ".zst", "");
  writeFileSync(
    join(cwd, "app-server"),
    `
    const { createInterface } = require("node:readline");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      if (method === "thread/archive" || method === "thread/unarchive") {
        const kind = method === "thread/archive" ? "" : "archived ";
        send({id, error: {code: -32600, message: "no " + kind + "rollout found for thread id " + params.threadId}});
      }
      if (method === "thread/read") {
        if (params.threadId === "missing") {
          return send({id, error: {code: -32600, message: "thread not loaded: missing"}});
        }
        if (params.threadId === "unavailable") {
          return send({id, error: {code: -32603, message: "could not read rollout"}});
        }
        const path = params.threadId === "archived" ? ${JSON.stringify(archivedPath)} : ${JSON.stringify(activePath)};
        send({id, result: {thread: {id: params.threadId, path}}});
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  try {
    await expect(agent.setThreadArchived("archived", true)).resolves.toBeUndefined();
    await expect(agent.setThreadArchived("active", false)).resolves.toBeUndefined();
    await expect(agent.setThreadArchived("active", true)).rejects.toThrow("no rollout found");
    await expect(agent.setThreadArchived("archived", false)).rejects.toThrow("no archived rollout found");
    await expect(agent.setThreadArchived("missing", true)).rejects.toMatchObject({ reason: "missing" });
    await expect(agent.setThreadArchived("missing", false)).rejects.toMatchObject({ reason: "missing" });
    await expect(agent.setThreadArchived("unavailable", true)).rejects.toThrow("could not read rollout");
    rmSync(archivedPath);
    await expect(agent.setThreadArchived("archived", true)).rejects.toMatchObject({ reason: "missing" });
    await expect(agent.setThreadArchived("archived", false)).rejects.toMatchObject({ reason: "missing" });
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps handling App Server notifications with deep and oversized tool data", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-tool-preview-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const { createInterface } = require("node:readline");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const deep = "[".repeat(20000) + "0" + "]".repeat(20000);
    createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
      if (method === "thread/start") send({id, result: {
        thread: {id: "main"}, activePermissionProfile: {id: "reviewbuddy"}, approvalsReviewer: "user",
      }});
      if (method === "turn/start") {
        const turn = {id: "review", status: "completed"};
        send({id, result: {turn}});
        process.stdout.write(
          '{"method":"item/completed","params":{"threadId":"main","turnId":"review","item":' +
          '{"id":"deep","type":"mcpToolCall","tool":"Deep","arguments":' + deep + ',"result":' + deep + '}}}\\n'
        );
        send({method: "item/completed", params: {
          threadId: "main", turnId: "review", item: {
            id: "big", type: "mcpToolCall", tool: "Big",
            arguments: {path: "a".repeat(1000000)}, result: {text: "🧪".repeat(200000)},
          },
        }});
        send({method: "turn/completed", params: {threadId: "main", turn}});
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const calls: AgentToolCall[] = [];
  try {
    await agent.runTurn(
      {
        prKey: "o/r#7",
        threadId: "",
        history: [],
        onTool: (_, call) => {
          if (call) calls.push(call);
        },
      },
      "Review",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0].input).toContain("nesting truncated");
    expect(calls[0].output).toContain("nesting truncated");
    for (const preview of [calls[1].input, calls[1].output!]) {
      expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(MAX_TOOL_PAYLOAD_BYTES);
      expect(preview).toContain("truncated");
    }
    expect(calls[1].output).toContain("🧪");
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("updates tool rows after their turn and reconciles disconnected calls when Codex replays a result", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-tool-results-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const { existsSync } = require("node:fs");
    const { createInterface } = require("node:readline");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const item = (id, status) => ({id, status, type: "commandExecution", command: "cat notes.md"});
    const event = (method, value) => ({method, params: {threadId: "main", turnId: "first", item: value}});
    const thread = {thread: {id: "main"}, activePermissionProfile: {id: "reviewbuddy"}, approvalsReviewer: "user"};
    let resumed = false;
    createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
      if (method === "thread/start") send({id, result: thread});
      if (method === "thread/resume") {
        resumed = true;
        const completion = event("item/completed", {...item("replay", "completed"), aggregatedOutput: "replayed output"});
        process.stdout.write([JSON.stringify({id, result: thread}), JSON.stringify(completion), ""].join("\\n"));
      }
      if (method === "turn/start") {
        const turn = {id: resumed ? "next" : "first", status: "completed"};
        send({id, result: {turn}});
        if (!resumed) {
          send(event("item/started", item("late", "inProgress")));
          send(event("item/started", item("replay", "inProgress")));
        }
        send({method: "turn/completed", params: {threadId: "main", turn}});
        if (!resumed) {
          const poll = setInterval(() => {
            if (!existsSync("turn-returned")) return;
            clearInterval(poll);
            send(event("item/completed", {...item("late", "completed"), aggregatedOutput: "late output"}));
            process.stdout.end(() => process.exit(0));
          }, 10);
        }
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const path = join(cwd, "state.sqlite");
  let store = await Store.open(path);
  const prKey = "o/r#7";
  store.insertPr({ repo: "o/r", number: 7, title: "PR", url: "", author: "a", state: "open" });
  const messages = () => store.listMessages(prKey);
  const conversation: AgentConversation = {
    prKey,
    threadId: "",
    history: [],
    model: "default",
    reasoning: "medium",
    onTool: (description, call) => store.recordToolActivity(prKey, description, call, {}),
  };
  try {
    const { threadId } = await agent.runTurn(conversation, "Review");
    const [late, replay] = messages();
    expect(late.toolCall).toBe("pending");
    expect(replay.toolCall).toBe("pending");
    writeFileSync(join(cwd, "turn-returned"), "");
    await vi.waitFor(() => {
      const [finished, disconnected] = messages();
      expect(finished.toolCall).toBe("complete");
      expect(store.messageDetails(prKey, finished.id)?.toolCall?.output).toContain("late output");
      expect(disconnected.toolCall).toBe("unavailable");
    });

    store.close();
    store = await Store.open(path);
    expect(messages()[1].toolCall).toBe("unavailable");
    expect(store.messageDetails(prKey, replay.id)?.toolCall?.input).toContain("cat notes.md");
    await agent.runTurn({ ...conversation, threadId }, "Continue");
    expect(messages().map(({ id }) => id)).toEqual([late.id, replay.id]);
    expect(store.messageDetails(prKey, replay.id)?.toolCall?.output).toContain("replayed output");
  } finally {
    agent.close();
    store.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it.each(["recreate", "start", "metadata", "neither"] as const)(
  "recovers after deleting the project (failure at %s)",
  async (failsAt) => {
    const cwd = mkdtempSync(join(tmpdir(), "rb-app-server-"));
    writeFileSync(
      join(cwd, "app-server"),
      `
    const { createInterface } = require("node:readline");
    const assert = require("node:assert/strict");
    assert.ok(process.argv.includes("agents.enabled=false"));
    assert.ok(process.argv.includes("features.multi_agent=false"));
    assert.ok(process.argv.includes("features.multi_agent_v2=false"));
    assert.ok(process.argv.includes("memories.generate_memories=false"));
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const failsAt = ${JSON.stringify(failsAt)};
    const laterProjects = failsAt === "neither" || failsAt === "metadata"
      ? ["second", "second"]
      : [...(failsAt === "start" ? ["second"] : []), undefined, "third"];
    const expectedProjects = ["first", "first", "first", ...laterProjects];
    let starts = 0;
    let replacementAttempts = 0;
    let deleted = false;
    createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      if (method === "initialize") send({ id, result: {} });
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") {
        if (!params.metadata) {
          if (deleted) {
            send({ id, error: { code: -32603, message: "idempotency key refers to deleted project: " + params.idempotencyKey } });
          } else {
            send({ id, result: { project: { id: "first" } } });
          }
          return;
        }
        replacementAttempts++;
        assert.equal(params.metadata.reviewBuddy, "com.kimballa.reviewbuddy.agents:" + ${JSON.stringify(cwd)});
        if (replacementAttempts === 1 && failsAt === "recreate") {
          send({ id, error: { code: -32603, message: "could not recreate project" } });
          return;
        }
        send({ id, result: { project: { id: replacementAttempts === 1 ? "second" : "third" } } });
      }
      if (method === "project/list") send({ id, result: { data: [] } });
      if (method === "project/read") {
        send({ id, result: { project: { roots: [{ path: ${JSON.stringify(cwd)} }] } } });
      }
      if (method === "thread/start") {
        assert.equal(params.projectId, expectedProjects[starts++]);
        assert.equal(params.cwd, ${JSON.stringify(cwd)});
        assert.equal(params.permissions, "reviewbuddy");
        if (starts === 2) {
          send({ id, error: { code: -32600, message: "invalid model" } });
          return;
        }
        if (starts === 3 || (params.projectId === "second" && failsAt === "start")) {
          deleted = true;
          send({ id, error: { code: -32600, message: "project not found: " + params.projectId } });
          return;
        }
        if (starts === 4 && failsAt === "metadata") {
          send({ id, error: { code: -32603, message: "could not set client metadata" } });
          return;
        }
        send({ id, result: { thread: { id: "thread-" + starts }, activePermissionProfile: { id: params.permissions }, approvalsReviewer: params.approvalsReviewer } });
      }
      if (method === "turn/start") {
        const turn = { id: "turn", status: "completed" };
        send({ id, result: { turn } });
        send({ method: "turn/completed", params: { threadId: params.threadId, turn } });
      }
    });
  `,
    );
    const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
    const conversation = { prKey: "o/r#7", threadId: "", history: [] };
    try {
      await expect(agent.runTurn(conversation, "Review")).resolves.toMatchObject({ threadId: "thread-1" });
      await expect(agent.runTurn(conversation, "Review")).rejects.toThrow("invalid model");
      const recoveredStart = failsAt === "start" ? 5 : 4;
      const recovered = agent.runTurn(conversation, "Review");
      if (failsAt === "metadata") {
        await expect(recovered).rejects.toThrow("could not set client metadata");
      } else {
        await expect(recovered).resolves.toMatchObject({ threadId: "thread-" + recoveredStart });
      }
      await expect(agent.runTurn({ ...conversation, prKey: "o/r#8" }, "Review")).resolves.toMatchObject({
        threadId: "thread-" + (recoveredStart + 1),
      });
    } finally {
      agent.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it("keeps both runtime roots when two App Server processes share a project", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rb-project-roots-"));
  const packagedRuntime = join(dir, "data", "runtime");
  const checkouts = [join(dir, "first"), join(dir, "second")];
  const rootsFile = join(dir, "roots.json");
  writeFileSync(rootsFile, JSON.stringify([{ path: packagedRuntime }]));
  const agents = checkouts.map((cwd) => {
    mkdirSync(cwd);
    writeFileSync(
      join(cwd, "app-server"),
      `
      const { createInterface } = require("node:readline");
      const { readFileSync, writeFileSync } = require("node:fs");
      const rootsFile = ${JSON.stringify(rootsFile)};
      const respond = (id, result) => process.stdout.write(JSON.stringify({ id, result }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") respond(id, {});
        ${nativeAgentPolicyReplies("respond")}
        if (method === "project/create") respond(id, { project: { id: "shared" } });
        if (method === "project/read") {
          respond(id, { project: { roots: JSON.parse(readFileSync(rootsFile, "utf8")) } });
        }
        if (method === "project/update") {
          setTimeout(() => {
            writeFileSync(rootsFile, JSON.stringify(params.roots));
            respond(id, {});
          }, 75);
        }
        if (method === "thread/start") respond(id, { thread: { id: params.projectId }, activePermissionProfile: { id: params.permissions }, approvalsReviewer: params.approvalsReviewer });
        if (method === "turn/start") {
          const turn = { id: "turn", status: "completed" };
          respond(id, { turn });
          process.stdout.write(JSON.stringify({
            method: "turn/completed", params: { threadId: params.threadId, turn }
          }) + "\\n");
        }
      });
    `,
    );
    return new CodexAgent(parseConfig("").agent, cwd, process.execPath, packagedRuntime);
  });
  try {
    const replies = await Promise.all(
      agents.map((agent) => agent.runTurn({ prKey: "o/r#7", threadId: "", history: [] }, "Review")),
    );
    expect(replies.map(({ threadId }) => threadId)).toEqual(["shared", "shared"]);
    expect(JSON.parse(readFileSync(rootsFile, "utf8"))).toEqual(
      expect.arrayContaining([packagedRuntime, ...checkouts].map((path) => ({ path }))),
    );
  } finally {
    agents.forEach((agent) => agent.close());
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(["thread/started", "newThreadId", "receiverThreadId", "disconnect"] as const)(
  "observes native child activity announced by %s",
  async (announcement) => {
    const cwd = mkdtempSync(join(tmpdir(), "rb-app-server-"));
    const packagedRuntime = join(cwd, "data", "runtime");
    writeFileSync(
      join(cwd, "app-server"),
      `
    const { createInterface } = require("node:readline");
    const assert = require("node:assert/strict");
    const announcement = ${JSON.stringify(announcement)};
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const event = (method, params) => send({ method, params });
    assert(process.argv.includes("request_permissions_tool"));
    createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      if (method === "initialize") send({ id, result: {} });
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") {
        assert.equal(params.name, "ReviewBuddy-agents");
        assert.deepEqual(params.roots, [{ path: ${JSON.stringify(packagedRuntime)} }]);
        send({ id, result: { project: { id: "rb-project" } } });
      }
      if (method === "project/read") {
        assert.equal(params.projectId, "rb-project");
        send({ id, result: { project: { roots: [{ path: ${JSON.stringify(packagedRuntime)} }] } } });
      }
      if (method === "project/update") {
        assert.equal(params.projectId, "rb-project");
        assert.deepEqual(params.roots, [{ path: ${JSON.stringify(packagedRuntime)} }, { path: ${JSON.stringify(cwd)} }]);
        send({ id, result: {} });
      }
      if (method === "thread/start") {
        assert.equal(params.projectId, "rb-project");
        assert.equal(params.cwd, ${JSON.stringify(cwd)});
        assert.equal(params.permissions, "reviewbuddy");
        assert.equal(params.approvalPolicy.granular.sandbox_approval, false);
        assert.equal(params.approvalsReviewer, "user");
        assert.equal(params.model, "fake-model");
        send({ id, result: { thread: { id: "parent" }, activePermissionProfile: { id: params.permissions }, approvalsReviewer: params.approvalsReviewer } });
      }
      if (method === "thread/resume") {
        const threadId = params.threadId;
        assert(threadId === "child" || announcement === "disconnect" && ["unfinished", "idle-child"].includes(threadId));
        if (threadId === "idle-child") {
          send({ id, result: { thread: { id: threadId, status: {type: "idle"} } } });
          return;
        }
        send({ id, result: { thread: { id: threadId, agentNickname: announcement === "newThreadId" ? "Docs" : null } } });
        if (announcement === "receiverThreadId") {
          event("thread/started", { thread: { id: "child", parentThreadId: "parent", agentNickname: "Docs" } });
          event("item/completed", {
            threadId: "parent",
            item: { type: "subAgentActivity", agentThreadId: "child", agentPath: "reviewer/path", kind: "interacted" },
          });
        }
        if (threadId === "unfinished") {
          event("thread/status/changed", { threadId, status: { type: "active" } });
          process.exitCode = 0;
          process.stdin.destroy();
          return;
        }
        event("item/completed", {
          threadId,
          item: { type: "reasoning", summary: ["Child summary"], content: ["Raw reasoning"] },
        });
        event("item/completed", { threadId, item: { type: "agentMessage", text: "Child reply" } });
        event("turn/completed", { threadId, turn: { id: "child-turn", status: "completed" } });
        if (announcement !== "disconnect") {
          event("turn/completed", { threadId: "parent", turn: { id: "older-turn", status: "completed" } });
          event("item/completed", { threadId: "parent", turnId: "parent-turn", item: { type: "agentMessage", text: "Main reply" } });
          event("turn/completed", { threadId: "parent", turn: { id: "parent-turn", status: "completed" } });
        }
      }
      if (method === "turn/start") {
        assert.equal(params.threadId, "parent");
        assert.deepEqual(params.outputSchema.properties.reviewers.items.enum, ["Docs"]);
        event("item/completed", {
          threadId: "parent",
          turnId: "older-turn",
          item: { type: "reasoning", summary: ["Old turn summary"] },
        });
        event("item/completed", {
          threadId: "parent",
          turnId: "parent-turn",
          item: { type: "reasoning", summary: ["Parent summary", "Second part"], content: ["Raw reasoning"] },
        });
        send({ id, result: { turn: { id: "parent-turn" } } });
        if (announcement === "thread/started" || announcement === "disconnect") {
          event("thread/started", { thread: { id: "child", parentThreadId: "parent", agentNickname: "Docs" } });
          if (announcement === "disconnect") {
            event("thread/started", { thread: { id: "idle-child", parentThreadId: "parent" } });
            event("thread/started", { thread: { id: "unfinished", parentThreadId: "parent" } });
          }
        } else {
          event("item/completed", {
            threadId: "parent",
            item: {
              type: "collabToolCall", senderThreadId: "parent", [announcement]: "child",
              agentStatus: announcement === "receiverThreadId" ? { status: "running" } : undefined,
            },
          });
        }
        event("item/completed", {
          threadId: "unrelated",
          item: { type: "collabToolCall", senderThreadId: "unrelated", newThreadId: "ignore" },
        });
      }
    });
  `,
    );
    const agent = new CodexAgent(
      { ...parseConfig("").agent, model: "fake-model" },
      cwd,
      process.execPath,
      packagedRuntime,
    );
    try {
      const events: NativeReviewerEvent[] = [];
      const summaries: string[] = [];
      const turn = agent.runTurn(
        {
          prKey: "o/r#7",
          threadId: "",
          history: [],
          reviewerNames: ["Docs"],
          onNativeReviewer: (event) => events.push(event),
          onReasoning: (summary) => summaries.push(summary),
        },
        "Review",
      );
      if (announcement === "disconnect") {
        await expect(turn).rejects.toThrow("Codex App Server disconnected.");
        expect(
          events.filter(({ threadId }) => threadId === "idle-child").map(({ status }) => status),
        ).toEqual(["Running", "Idle"]);
        expect(events.filter(({ threadId }) => threadId === "unfinished").at(-1)).toEqual({
          threadId: "unfinished",
          status: "Interrupted",
        });
      } else {
        await expect(turn).resolves.toEqual({ threadId: "parent", text: "Main reply" });
      }
      agent.close();
      const childEvents = events.filter(({ threadId }) => threadId === "child");
      const announcedWithoutName = announcement === "newThreadId" || announcement === "receiverThreadId";
      if (announcedWithoutName) {
        expect(childEvents.filter(({ name }) => name)).toEqual([
          { threadId: "child", name: "Docs", status: undefined, text: undefined },
        ]);
      }
      expect(
        childEvents.filter(({ name, status, text }, index) => index === 0 || !name || status || text),
      ).toEqual([
        {
          threadId: "child",
          name: announcement === "thread/started" || announcement === "disconnect" ? "Docs" : undefined,
          status: announcement === "newThreadId" ? undefined : "Running",
        },
        { threadId: "child", reasoningSummary: "Child summary" },
        { threadId: "child", text: "Child reply" },
        { threadId: "child", status: "Complete" },
      ]);
      expect(events.some(({ threadId }) => threadId === "ignore")).toBe(false);
      expect(summaries).toEqual(["Parent summary\n\nSecond part"]);
    } finally {
      agent.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it("registers dynamic tools and limits calls to the active turn", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-tools-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
 const send=m=>process.stdout.write(JSON.stringify(m)+"\\n");
 const threadId="thread",turnId="turn";
 const call=(id,turnId)=>send({id,method:"item/tool/call",params:{threadId,turnId,tool:"ListIssues",arguments:{}}});
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params,result}=JSON.parse(line);
 if(method==="initialize")send({id,result:{}});
 ${nativeAgentPolicyReplies()}
 if(method==="project/create")send({id,error:{code:-1,message:"unsupported"}});
 if(method==="thread/start")send({id,result:{thread:{id:params.dynamicTools[0].name==="ListIssues"?threadId:null},activePermissionProfile:{id:params.permissions},approvalsReviewer:params.approvalsReviewer}});
 if(method==="turn/start"){
 send({id,result:{turn:{id:turnId}}});
 setImmediate(()=>call("old","stale"));
 }
 if(id==="old"&&!result.success)call("current",turnId);
 if(id==="current"){
 send({method:"item/completed",params:{threadId,turnId,item:{type:"agentMessage",text:result.contentItems[0].text}}});
 send({method:"turn/completed",params:{threadId,turn:{id:turnId,status:"completed"}}});
 }
 });
 `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  let calls = 0;
  try {
    const reply = await agent.runTurn(
      {
        prKey: "o/r#7",
        threadId: "",
        history: [],
        tools: {
          specs: [{ name: "ListIssues", description: "", inputSchema: {} }],
          call: async () => [++calls],
        },
      },
      "review",
    );
    expect(reply.text).toBe("[1]");
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it.each(["acknowledged", "rejected"] as const)(
  "waits for the cancelled turn when its interrupt is %s",
  async (result) => {
    const cwd = mkdtempSync(join(tmpdir(), "rb-interrupt-"));
    writeFileSync(
      join(cwd, "app-server"),
      `
 const fs=require("node:fs");
 const interruptResult=${JSON.stringify(result)};
 const send=m=>process.stdout.write(JSON.stringify(m)+"\\n");
 let starts=0;
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==="initialize")send({id,result:{}});
 ${nativeAgentPolicyReplies()}
 if(method==="project/create")send({id,error:{code:-1,message:"unsupported"}});
 if(method==="thread/start")send({id,result:{thread:{id:"specialist"},activePermissionProfile:{id:params.permissions},approvalsReviewer:params.approvalsReviewer}});
 if(method==="thread/resume")send({id,result:{thread:{id:"specialist",status:{type:"idle"}},activePermissionProfile:{id:params.permissions},approvalsReviewer:params.approvalsReviewer}});
 if(method==="turn/start"){
 if(++starts>1){
 if(!params.outputSchema || !fs.existsSync("release")) throw new Error("Selector started before cancellation");
 const turn={id:"next",status:"completed"};
 send({id,result:{turn}});
 send({method:"turn/completed",params:{threadId:"specialist",turn}});
 return;
 }
 send({id,result:{turn:{id:"review"}}});
 send({method:"item/completed",params:{threadId:"specialist",turnId:"review",item:{type:"reasoning",summary:["started"]}}});
 }
 if(method==="turn/interrupt"){
 fs.writeFileSync("interrupted",JSON.stringify(params));
 if(interruptResult==="rejected")send({id,error:{code:-32600,message:"Interrupt unavailable"}});
 else send({id,result:{}});
 send({method:"turn/completed",params:{threadId:"specialist",turn:{id:"older",status:"interrupted"}}});
 const timer=setInterval(()=>{
 if(!fs.existsSync("release"))return;
 clearInterval(timer);
 send({method:"turn/completed",params:{threadId:"specialist",turn:{id:"review",status:"interrupted"}}});
 },5);
 }
 });
 `,
    );
    const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
    const parent = new AbortController();
    const conversation = { prKey: "o/r#7", threadId: "", history: [], model: "fixture", reasoning: "low" };
    try {
      const outcome = agent
        .runTurn({ ...conversation, signal: parent.signal, onReasoning: () => parent.abort() }, "review")
        .catch((error: unknown) => error);
      await vi.waitFor(() =>
        expect(JSON.parse(readFileSync(join(cwd, "interrupted"), "utf8"))).toEqual({
          threadId: "specialist",
          turnId: "review",
        }),
      );
      const retry = { ...conversation, threadId: "specialist", reviewerNames: ["Docs"] };
      await expect(agent.runTurn(retry, "choose reviewers")).rejects.toThrow("active ReviewBuddy turn");
      writeFileSync(join(cwd, "release"), "");
      await expect(outcome).resolves.toEqual(expect.objectContaining({ message: "Review turn cancelled." }));
      await expect(agent.runTurn(retry, "choose reviewers")).resolves.toMatchObject({
        threadId: "specialist",
      });
    } finally {
      agent.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it.each(["missing", "archived", "active"] as const)(
  "handles an %s Codex thread before starting a turn",
  async (status) => {
    const cwd = mkdtempSync(join(tmpdir(), "rb-resume-"));
    writeFileSync(
      join(cwd, "app-server"),
      `
 const status=${JSON.stringify(status)};
 const send=m=>process.stdout.write(JSON.stringify(m)+"\\n");
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==="initialize")send({id,result:{}});
 ${nativeAgentPolicyReplies()}
 if(method==="thread/resume"){
 const threadId=params.threadId;
 if(status==="active")send({id,result:{thread:{id:threadId,status:{type:"active"}}}});
 else send({id,error:{code:-32600,message:status==="missing"
 ? "no rollout found for thread id "+threadId
 : "session "+threadId+" is archived. Run \`codex unarchive "+threadId+"\` to unarchive it first."}});
 }
 if(method==="turn/start")throw new Error("Unexpected turn");
 });
 `,
    );
    const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
    try {
      const retry = agent.runTurn({ prKey: "o/r#7", threadId: "saved", history: [] }, "retry");
      if (status === "active") await expect(retry).rejects.toThrow("still finishing the previous turn");
      else await expect(retry).rejects.toMatchObject({ reason: status, threadId: "saved" });
    } finally {
      agent.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it("keeps disabled skills, unrelated cache files, and symlink targets outside automatic read grants", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rb-redirected-plugin-cache-")));
  try {
    const home = join(root, "codex-home");
    const skill = join(home, "skills", "enabled");
    const disabled = join(home, "skills", "disabled");
    const outside = join(root, "outside");
    const cache = join(home, "plugins", "cache");
    const entry = join(skill, "SKILL.md");
    const personal = join(root, ".agents", "skills", "personal");
    const personalEntry = join(personal, "SKILL.md");
    const catalog = async (): Promise<string[]> => [entry, personalEntry];
    vi.stubEnv("CODEX_HOME", home);
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    for (const dir of [skill, personal, disabled, cache, join(outside, "cache")]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "");
    }
    symlinkSync(outside, join(skill, "linked"), "junction");
    expect(await areEnabledSkillReads([entry], catalog)).toBe(true);
    expect(await areEnabledSkillReads([personalEntry], catalog)).toBe(true);
    expect(await areEnabledSkillReads([join(disabled, "SKILL.md")], catalog)).toBe(false);
    expect(await areEnabledSkillReads([join(cache, "SKILL.md")], catalog)).toBe(false);
    expect(await areEnabledSkillReads([join(skill, "linked", "cache", "SKILL.md")], catalog)).toBe(false);

    rmSync(join(home, "plugins"), { recursive: true });
    symlinkSync(outside, join(home, "plugins"), "junction");
    const redirected = join(cache, "SKILL.md");
    expect(await areEnabledSkillReads([redirected], async () => [redirected])).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

it("limits mixed native grants to user-approved reads on the same thread", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-read-approval-"));
  const checkout = join(cwd, "checkout");
  const codexHome = join(cwd, "codex-home");
  const pluginSkill = join(codexHome, "plugins", "cache", "market", "review", "1", "skills", "audit");
  mkdirSync(checkout);
  mkdirSync(codexHome);
  writeFileSync(
    join(cwd, "app-server"),
    `
    const assert = require("node:assert/strict");
    const { realpathSync } = require("node:fs");
    const { join } = require("node:path");
    const skillDirectory = join(realpathSync(process.env.CODEX_HOME), "plugins", "cache", "market", "review", "1", "skills", "audit");
    const skillReference = join(skillDirectory, "references", "policy.md");
    let previousReviewer = "user";
    let timeoutExplained = false;
    let steerRequests = 0;
    let previousProfile = "reviewbuddy";
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    const event = (method, params) => send({method, params});
    require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params, result} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
      if (method === "thread/start") {
        assert.deepEqual(params.runtimeWorkspaceRoots, [realpathSync("checkout")]);
        assert.equal(params.approvalsReviewer, "user");
        assert.equal(params.approvalPolicy.granular.sandbox_approval, false);
        assert.equal(params.config.permissions.reviewbuddy.network.enabled, false);
        assert.equal(params.config.permissions["reviewbuddy-write"].network.enabled, false);
        assert.equal(params.config.permissions["reviewbuddy-network"].network.enabled, true);
        send({id, result: {thread: {id: "main"}, activePermissionProfile: {id: params.permissions}, approvalsReviewer: "user"}});
      }
      if (method === "thread/resume") send({id, result: {
        thread: {id: params.threadId},
        activePermissionProfile: {id: previousProfile},
        approvalsReviewer: previousReviewer,
      }});
      if (method === "config/read") send({id, result: {config: {}}});
      if (method === "skills/list") {
        assert.equal(params.forceReload, true);
        send({id, result: {data: [{skills: [{name: "audit", path: join(skillDirectory, "SKILL.md"), enabled: true}]}]}});
      }
      if (method === "model/list") send({id, result: {data: [
        {model: "cli-default", isDefault: true, defaultReasoningEffort: "medium"},
      ]}});
      if (method === "turn/start") {
        const online = params.input[0].text.startsWith("Network enabled");
        const full = params.input[0].text.startsWith("Full access");
        // A real App Server consults Auto-review before sending a manual request. Never select it
        // for native grants, so the client gets the exact mixed request and can limit the response.
        assert.equal(params.approvalsReviewer, "user");
        assert.equal(params.permissions, online ? "reviewbuddy-network" : full ? ":danger-full-access" : "reviewbuddy");
        previousReviewer = params.approvalsReviewer;
        previousProfile = params.permissions;
        if (full) {
          assert.equal(params.approvalPolicy, "never");
          send({id, result: {turn: {id: "current"}}});
          event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
          return;
        }
        if (online) {
          assert.equal(params.model, "next-model");
          assert.equal(params.effort, "high");
        }
        if (params.input[0].text.startsWith("Review manually again")) {
          assert.equal(params.model, "cli-default");
          assert.equal(params.effort, "medium");
        }
        assert.equal(params.approvalPolicy.granular.request_permissions, true);
        assert.equal(params.approvalPolicy.granular.sandbox_approval, false);
        send({id, result: {turn: {id: "current"}}});
        event("turn/started", {threadId: "main", turn: {id: "current"}});
        if (params.input[0].text.startsWith("Review manually again")) {
          send({id: "skill", method: "item/permissions/requestApproval", params: {
            threadId: "main", turnId: "current",
            permissions: {fileSystem: {read: [skillReference], write: [skillDirectory]}, network: {enabled: true}},
          }});
          return;
        }
        const search = {
          id: "search", type: "commandExecution", command: "rg -n needle",
          commandActions: [{type: "search", query: "needle"}],
        };
        event("item/started", {threadId: "main", turnId: "current", item: {
          ...search, status: "inProgress",
        }});
        event("item/completed", {threadId: "main", turnId: "current", item: {
          ...search, status: "completed", aggregatedOutput: "notes.md:1:needle\\n", exitCode: 0,
        }});
        event("thread/started", {thread: {id: "specialist", parentThreadId: "main"}});
        event("item/completed", {threadId: "specialist", turnId: "child", item: {
          id: "read-file", type: "mcpToolCall", tool: "ReadFile",
          arguments: {path: "notes.md"}, result: {content: [{type: "text", text: "needle"}]},
        }});
        send({id: online ? "timeout" : "read", method: "item/permissions/requestApproval", params: {
          threadId: "specialist", turnId: "child", reason: "Read the notes", permissions: {
            network: {enabled: true},
            fileSystem: {read: ["/external/notes.md", "relative"], write: ["/external"], entries: [
              {access: "read", path: {type: "path", path: "/external/notes-\u202E.md"}},
              {access: "write", path: {type: "path", path: "/external/write"}},
              {access: "read", path: {type: "glob_pattern", pattern: "/external/*"}},
            ]},
          },
        }});
      }
      if (id === "read") {
        assert.deepEqual(result, {scope: "turn", permissions: {fileSystem: {read: ["/external/notes.md"], write: null, entries: [
          {access: "read", path: {type: "path", path: "/external/notes-\u202E.md"}},
        ]}}});
        event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
      }
      if (method === "turn/steer") {
        assert.equal(params.threadId, "specialist");
        assert.equal(params.expectedTurnId, "child");
        assert.match(params.input[0].text, /ReviewBuddy denied.*timeout/);
        // Leave the second explanation unanswered to exercise the client's fallback.
        if (++steerRequests === 2) return;
        setTimeout(() => {
          timeoutExplained = true;
          send({id, result: {turnId: "child"}});
        }, 30);
      }
      if (id === "timeout") {
        assert.equal(timeoutExplained, true);
        assert.deepEqual(result, {scope: "turn", permissions: {}});
        send({id: "timeout-without-steer", method: "item/permissions/requestApproval", params: {
          threadId: "specialist", turnId: "child", permissions: {fileSystem: {read: ["/external/other.md"]}},
        }});
      }
      if (id === "timeout-without-steer") {
        assert.equal(steerRequests, 2);
        assert.deepEqual(result, {scope: "turn", permissions: {}});
        event("turn/completed", {threadId: "specialist", turn: {id: "child", status: "completed"}});
        event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
      }
      if (id === "skill") {
        assert.deepEqual(result, {scope: "turn", permissions: {fileSystem: {read: [skillReference], write: null}}});
        event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const mainTools: Parameters<NonNullable<AgentConversation["onTool"]>>[] = [];
  const childTools: NativeReviewerEvent[] = [];
  const approvals: unknown[] = [];
  let expire = false;
  try {
    vi.stubEnv("CODEX_HOME", codexHome);
    const conversation: AgentConversation = {
      prKey: "o/r#7",
      threadId: "",
      history: [],
      workingDirectory: realpathSync(checkout),
      onTool: (...event) => mainTools.push(event),
      onNativeReviewer: (event) => {
        if (event.tool) childTools.push(event);
      },
      onReadApproval: async (_, paths, reason, threadId) => {
        approvals.push({ paths, reason, threadId });
        if (expire) throw new PermissionTimeoutError();
      },
    };
    const { threadId } = await agent.runTurn(conversation, "Review");
    expect(mainTools.map(([description]) => description)).toEqual(["Searching files.", "Searching files."]);
    const [started, completed] = mainTools.map(([, call]) => call!);
    expect(started.id).toBe(completed.id);
    expect(started.output).toBeUndefined();
    expect(JSON.parse(started.input)).toMatchObject({ command: "rg -n needle" });
    expect(JSON.parse(completed.output!)).toEqual({
      status: "completed",
      aggregatedOutput: "notes.md:1:needle\n",
      exitCode: 0,
    });
    expect(childTools).toMatchObject([
      {
        threadId: "specialist",
        tool: "Calling ReadFile.",
        toolCall: {
          input: expect.stringContaining('"path": "notes.md"'),
          output: expect.stringContaining('"text": "needle"'),
        },
      },
      { threadId: "specialist", tool: "Requested filesystem read access." },
    ]);
    expect(approvals).toEqual([
      {
        paths: ["/external/notes.md", "/external/notes-\u202E.md"],
        reason: "Read the notes",
        threadId: "specialist",
      },
    ]);
    expire = true;
    await agent.runTurn(
      {
        ...conversation,
        threadId,
        settings: {
          model: "next-model",
          reasoningEffort: "high",
          sandboxMode: "workspace-write",
          networkAccess: true,
        },
      },
      "Network enabled",
    );
    expect(approvals).toHaveLength(3);
    await agent.runTurn(
      {
        ...conversation,
        threadId,
        settings: { model: "", reasoningEffort: "", sandboxMode: "danger-full-access", networkAccess: false },
      },
      "Full access",
    );
    mkdirSync(join(pluginSkill, "references"), { recursive: true });
    writeFileSync(join(pluginSkill, "SKILL.md"), "");
    writeFileSync(join(pluginSkill, "references", "policy.md"), "");
    await agent.runTurn({ ...conversation, threadId }, "Review manually again");
    expect(approvals).toHaveLength(3);
    expect(mainTools.map(([description]) => description)).toContain(
      "Allowed read access to installed skills.",
    );
  } finally {
    vi.unstubAllEnvs();
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps native approvals with the child turn after the parent moves on", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-child-approval-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const assert = require("node:assert/strict");
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    const event = (method, params) => send({method, params});
    const complete = (threadId, id) => event("turn/completed", {threadId, turn: {id, status: "completed"}});
    const request = (id, turnId) => send({id, method: "item/permissions/requestApproval", params: {
      threadId: "child", turnId, permissions: {fileSystem: {read: ["/external/" + id]}},
    }});
    require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params, result} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
      if (method === "thread/start" || method === "thread/resume") send({id, result: {
        thread: {id: params.threadId ?? "parent"},
        activePermissionProfile: {id: "reviewbuddy"}, approvalsReviewer: "user",
      }});
      if (method === "turn/start" && params.input[0].text.startsWith("First")) {
        send({id, result: {turn: {id: "first"}}});
        event("thread/started", {thread: {id: "child", parentThreadId: "parent"}});
        event("turn/started", {threadId: "child", turn: {id: "child-turn"}});
        request("after-parent", "child-turn");
        complete("parent", "first");
      } else if (method === "turn/start") {
        send({id, result: {turn: {id: "second"}}});
        event("item/started", {threadId: "parent", turnId: "second", item: {type: "commandExecution"}});
        request("stale", "old-child-turn");
      }
      if (id === "stale") assert.deepEqual(result.permissions, {});
      if (id === "after-parent") {
        assert.deepEqual(result.permissions.fileSystem.read, ["/external/after-parent"]);
        request("resolved", "child-turn");
        event("serverRequest/resolved", {threadId: "child", requestId: "resolved"});
        request("at-finish", "child-turn");
        complete("child", "child-turn");
        request("finished", "child-turn");
      }
      if (id === "resolved" || id === "at-finish") throw new Error("A closed request got a response");
      if (id === "finished") {
        assert.deepEqual(result.permissions, {});
        complete("parent", "second");
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  let approve!: () => void;
  const decision = new Promise<void>((resolve) => {
    approve = resolve;
  });
  const requests = new Map<string, AbortSignal>();
  try {
    const conversation = { prKey: "o/r#7", threadId: "", history: [], model: "fixture", reasoning: "low" };
    const { threadId } = await agent.runTurn(
      {
        ...conversation,
        onReadApproval: async (signal, [path], _, nativeThreadId) => {
          expect(nativeThreadId).toBe("child");
          requests.set(path, signal);
          if (path === "/external/after-parent") await decision;
          else await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        },
      },
      "First review",
    );
    expect(requests.get("/external/after-parent")?.aborted).toBe(false);
    let secondStarted = false;
    const next = agent.runTurn(
      {
        ...conversation,
        threadId,
        onTool: () => {
          secondStarted = true;
        },
        onReadApproval: async () => {
          throw new Error("Child approval was routed to the next parent turn");
        },
      },
      "Second review",
    );
    await expect.poll(() => secondStarted).toBe(true);
    approve();
    await next;
    expect([...requests.keys()]).toEqual([
      "/external/after-parent",
      "/external/resolved",
      "/external/at-finish",
    ]);
    expect(requests.get("/external/resolved")?.aborted).toBe(true);
    expect(requests.get("/external/at-finish")?.aborted).toBe(true);
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("blocks a new turn after a failed interrupt until Codex reports the thread idle", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-interrupt-reconcile-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const assert = require("node:assert/strict");
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    let resumes = 0;
    let started = 0;
    require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
      if (method === "thread/start" || method === "thread/resume") send({id, result: {
        thread: {id: "parent", status: {type: method === "thread/resume" && resumes++ === 0 ? "active" : "idle"}},
        activePermissionProfile: {id: "reviewbuddy"}, approvalsReviewer: "user",
      }});
      if (method === "turn/interrupt") send({id, error: {code: -1, message: "interrupt failed"}});
      if (method === "turn/start") {
        const turnId = "turn-" + ++started;
        send({id, result: {turn: {id: turnId}}});
        if (started === 1) {
          send({method: "item/completed", params: {threadId: "parent", turnId, item: {
            type: "reasoning", summary: ["started"],
          }}});
        } else {
          assert.equal(resumes, 2);
          assert.equal(params.permissions, "reviewbuddy-write");
          send({method: "turn/completed", params: {threadId: "parent", turn: {id: turnId, status: "completed"}}});
        }
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const parent = new AbortController();
  try {
    const conversation = { prKey: "o/r#7", threadId: "", history: [], model: "fixture", reasoning: "low" };
    await expect(
      agent.runTurn({ ...conversation, signal: parent.signal, onReasoning: () => parent.abort() }, "Review"),
    ).rejects.toThrow("cancelled before Codex confirmed it ended");
    const next: AgentConversation = {
      ...conversation,
      threadId: "parent",
      settings: {
        model: "fixture",
        reasoningEffort: "low",
        sandboxMode: "workspace-write",
        networkAccess: false,
      },
    };
    await expect(agent.runTurn(next, "Blocked")).rejects.toThrow("still finishing the previous turn");
    await expect(agent.runTurn(next, "Resume")).resolves.toMatchObject({ threadId: "parent" });
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 10_000);

it("keeps resumed messages queued while a stopped Codex turn is still active", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-stop-resume-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    let starts = 0;
    require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      const idle = fs.existsSync("release");
      if (method === "initialize") send({id, result: {}});
      ${nativeAgentPolicyReplies()}
      if (method === "thread/resume" || method === "thread/read") {
        if (method === "thread/read") fs.writeFileSync("checked", "");
        send({id, result: {
          thread: {id: "parent", status: {type: starts === 0 || idle ? "idle" : "active"}},
          activePermissionProfile: {id: "reviewbuddy"}, approvalsReviewer: "user",
        }});
      }
      if (method === "turn/interrupt") send({id, error: {code: -1, message: "interrupt failed"}});
      if (method === "turn/start") {
        const turnId = "turn-" + ++starts;
        if (starts > 1) {
          assert.ok(idle, "a second prompt reached Codex before it was idle");
          fs.writeFileSync("resumed", params.input[0].text);
        }
        send({id, result: {turn: {id: turnId}}});
        if (starts === 1) {
          send({method: "item/completed", params: {threadId: "parent", turnId, item: {
            type: "reasoning", summary: ["started"],
          }}});
        } else {
          send({method: "turn/completed", params: {threadId: "parent", turn: {id: turnId, status: "completed"}}});
        }
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const parent = new AbortController();
  const key = "o/r#7";
  let started = false;
  let stopError: unknown;
  const queue = new TurnQueue(async (prKey, job) => {
    if (job.kind !== "chat") throw new Error("Expected chat");
    await agent
      .runTurn(
        {
          prKey,
          threadId: "parent",
          history: [],
          model: "fixture",
          reasoning: "low",
          ...(job.messages[0] === "Stop me" && {
            signal: parent.signal,
            onReasoning: () => {
              started = true;
            },
          }),
        },
        job.messages.join("\n"),
      )
      .catch((error: unknown) => {
        if (job.messages[0] !== "Stop me") throw error;
        stopError = error;
      });
  });
  try {
    queue.submitMessage(key, { id: 1, body: "Stop me" });
    await vi.waitFor(() => expect(started).toBe(true));
    queue.submitMessage(key, { id: 2, body: "First queued question" });
    queue.pause(key);
    parent.abort(USER_STOPPED_TURN);
    queue.resume(key);
    queue.submitMessage(key, { id: 3, body: "Second queued question" });
    await vi.waitFor(() => expect(existsSync(join(cwd, "checked"))).toBe(true), { timeout: 7_000 });
    expect(queue.activity(key)).toMatchObject({ stopping: true, queuedMessageIds: [2, 3] });
    expect(existsSync(join(cwd, "resumed"))).toBe(false);
    writeFileSync(join(cwd, "release"), "");
    await queue.whenIdle(key);
    expect(stopError).toMatchObject({ message: "Review turn cancelled." });
    expect(queue.activity(key).queuedMessageIds).toEqual([]);
    expect(readFileSync(join(cwd, "resumed"), "utf8")).toMatch(
      /^First queued question\nSecond queued question\n\n/,
    );
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 12_000);

it.each([
  "active status",
  "failed status checks",
  "unanswered start",
  "Stop before the start response",
  "Stop before the first start response",
] as const)("bounds interruption recovery and protects the thread after %s", async (scenario) => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-stop-deadline-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
      const fs = require("node:fs");
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      const scenario = ${JSON.stringify(scenario)};
      let starts = 0;
      let threads = 0;
      require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
        const {id, method, params} = JSON.parse(line);
        const idle = fs.existsSync("release");
        if (method === "initialize") send({id, result: {}});
        ${nativeAgentPolicyReplies()}
        if (method === "project/create") send({id, error: {code: -1, message: "unsupported"}});
        if (method === "thread/start") {
          fs.writeFileSync("threads", String(++threads));
          send({id, result: {
            thread: {id: threads === 1 ? "parent" : "replacement", status: {type: "idle"}},
            activePermissionProfile: {id: params.permissions}, approvalsReviewer: "user",
          }});
        }
        if (method === "thread/read") {
          fs.writeFileSync("checked", "");
          if (scenario === "failed status checks") {
            send({id, error: {code: -1, message: "status unavailable"}});
            return;
          }
        }
        if (method === "thread/resume" || method === "thread/read") send({id, result: {
          thread: {id: "parent", status: {type: starts === 0 || idle ? "idle" : "active"}},
          activePermissionProfile: {id: "reviewbuddy"}, approvalsReviewer: "user",
        }});
        if (method === "turn/start") {
          const turnId = "turn-" + ++starts;
          fs.writeFileSync("starts", String(starts));
          if (starts === 1 && ["unanswered start", "Stop before the start response", "Stop before the first start response"].includes(scenario)) return;
          if (fs.existsSync("deny")) {
            send({id, error: {code: -1, message: "prompt rejected"}});
            return;
          }
          send({id, result: {turn: {id: turnId}}});
          if (starts > 1) send({method: "turn/completed", params: {
            threadId: "parent", turn: {id: turnId, status: "completed"},
          }});
        }
        if (method === "turn/interrupt") send({id, error: {code: -1, message: "interrupt failed"}});
      });
      `,
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const stop = new AbortController();
  const delivery = vi.fn();
  const firstTurn = scenario === "Stop before the first start response";
  const conversation = {
    prKey: "o/r#7",
    threadId: firstTurn ? "" : "parent",
    mainConversation: true,
    history: [],
    model: "fixture",
    reasoning: "low",
    onChatDelivery: delivery,
  };
  try {
    const outcome = agent
      .runTurn({ ...conversation, signal: stop.signal }, "Previous prompt")
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(existsSync(join(cwd, "starts"))).toBe(true));
    if (scenario === "unanswered start") {
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(outcome).resolves.toMatchObject({
        message: "Codex App Server did not answer turn/start.",
      });
      expect(delivery.mock.calls).toEqual([["dispatching"]]);
    } else if (scenario === "Stop before the start response" || firstTurn) {
      stop.abort(USER_STOPPED_TURN);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(outcome).resolves.toBeInstanceOf(ReviewStopTimeoutError);
      expect(delivery.mock.calls).toEqual([["dispatching"]]);
    } else {
      await vi.waitFor(() => expect(delivery).toHaveBeenCalledWith("accepted"));
      stop.abort(USER_STOPPED_TURN);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(existsSync(join(cwd, "checked"))).toBe(true));
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(outcome).resolves.toBeInstanceOf(ReviewStopTimeoutError);
    }
    delivery.mockClear();
    await expect(agent.runTurn(conversation, "Waiting question")).rejects.toBeInstanceOf(
      ReviewThreadBusyError,
    );
    expect(delivery).not.toHaveBeenCalled();
    expect(readFileSync(join(cwd, "starts"), "utf8")).toBe("1");
    writeFileSync(join(cwd, "release"), "");
    writeFileSync(join(cwd, "deny"), "");
    await expect(agent.runTurn(conversation, "Waiting question")).rejects.toThrow("prompt rejected");
    expect(delivery.mock.calls).toEqual([["dispatching"], ["pending"]]);
    rmSync(join(cwd, "deny"));
    delivery.mockClear();
    await expect(agent.runTurn(conversation, "Waiting question")).resolves.toMatchObject({
      threadId: "parent",
    });
    expect(delivery.mock.calls).toEqual([["dispatching"], ["accepted"]]);
    if (firstTurn) expect(readFileSync(join(cwd, "threads"), "utf8")).toBe("1");
  } finally {
    agent.close();
    vi.useRealTimers();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it.each(["agents enabled", "managed v2"] as const)(
  "refuses to start or resume a review when Codex reports %s",
  async (policy) => {
    const cwd = mkdtempSync(join(tmpdir(), "rb-native-policy-"));
    writeFileSync(
      join(cwd, "app-server"),
      `
      const enabled = ${JSON.stringify(policy === "agents enabled")};
      const send = (id, result) => process.stdout.write(JSON.stringify({id, result}) + "\\n");
      require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
        const {id, method} = JSON.parse(line);
        if (method === "initialized") return;
        if (method === "initialize") return send(id, {});
        if (method === "config/read") return send(id, { config: { agents: { enabled } } });
        if (method === "experimentalFeature/list") return send(id, { data: [
          { name: "multi_agent", enabled: false },
          { name: "multi_agent_v2", enabled: true },
        ] });
        throw new Error("Unexpected work before validating the native agent policy: " + method);
      });
      `,
    );
    const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
    try {
      for (const threadId of ["", "existing"]) {
        await expect(agent.runTurn({ prKey: "o/r#7", threadId, history: [] }, "review")).rejects.toThrow(
          "Codex could not confirm that native subagents are disabled",
        );
      }
    } finally {
      agent.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it("submits explicit skills alongside the text in turn/start", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-skill-input-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
 const send=message=>process.stdout.write(JSON.stringify(message)+"\\n");
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {method,id,params}=JSON.parse(line);
  if(method==="initialize")send({id,result:{}});
  ${nativeAgentPolicyReplies()}
  if(method==="project/create")send({id,error:{code:-1,message:"unsupported"}});
  if(method==="thread/start")send({id,result:{thread:{id:"main"},activePermissionProfile:{id:"reviewbuddy"},approvalsReviewer:"user"}});
  if(method==="turn/start"){
   require("node:fs").writeFileSync("inputs",JSON.stringify(params.input));
   const turn={id:"turn",status:"completed"};
   send({id,result:{turn}});
   send({method:"turn/completed",params:{threadId:"main",turn}});
  }
 });
 `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const skill = { name: "audit", path: join(cwd, "audit", "SKILL.md") };
  try {
    await agent.runTurn({ prKey: "chat:1", threadId: "", history: [], skills: [skill] }, "$audit");
    expect(JSON.parse(readFileSync(join(cwd, "inputs"), "utf8"))).toMatchObject([
      { type: "text", text: "$" },
      { type: "text", text: expect.stringContaining("audit") },
      { type: "skill", ...skill },
    ]);
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it.each(["isolated", "unsupported", "late"])(
  "dispatches one Luna title request only after a timely isolation confirmation (%s)",
  async (scenario) => {
    const late = scenario === "late";
    const isolated = scenario !== "unsupported";
    const cwd = mkdtempSync(join(tmpdir(), "rb-chat-title-"));
    writeFileSync(
      join(cwd, "app-server"),
      `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const { createInterface } = require("node:readline");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    const threadId = "chat-title";
    let turns = 0;
    createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      else if (method === "model/list") send({id, result: {data: [
        {model: "gpt-6-luna"}, {model: "gpt-5.6-luna"}, {model: "gpt-9-luna", hidden: true},
      ]}});
      else if (method === "thread/start") {
        assert.equal(params.model, "gpt-6-luna");
        assert.equal(params.ephemeral, true);
        assert.equal(params.isolatedDynamicTools, true);
        assert.equal(params.approvalPolicy, "never");
        assert.deepEqual(params.environments, []);
        assert.deepEqual(params.dynamicTools, []);
        assert.equal(params.projectId, undefined);
        const acknowledge = () => send({
          id, result: { thread: { id: threadId }, isolatedDynamicTools: ${isolated} },
        });
        if (${late}) {
          fs.writeFileSync("start-requested", "");
          const timer = setInterval(() => {
            if (fs.existsSync("release-response")) {
              clearInterval(timer);
              acknowledge();
            }
          }, 5);
        } else acknowledge();
      } else if (method === "turn/start") {
        assert.equal(${scenario === "isolated"}, true);
        assert.equal(++turns, 1);
        assert.equal(params.threadId, threadId);
        assert.equal(params.model, "gpt-6-luna");
        assert.equal(params.effort, "low");
        assert.deepEqual(params.input, [{ type: "text", text: "Assess the migration.", text_elements: [] }]);
        const turn = {id: "title", status: "completed"};
        send({id, result: {turn}});
        send({method: "item/completed", params: {
          threadId, turnId: turn.id, item: {type: "agentMessage", text: "Migration assessment"},
        }});
        send({method: "turn/completed", params: { threadId, turn }});
      } else if (method === "thread/unsubscribe") {
        assert.equal(params.threadId, threadId);
        if (${late}) fs.writeFileSync("unsubscribed", "");
        send({id, result: {}});
      } else assert.equal(method, "initialized");
    });
    `,
    );
    if (late) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
    try {
      const title = agent.summarizeChat("Assess the migration.", new AbortController().signal);
      if (late) {
        const outcome = expect(title).rejects.toThrow("Codex App Server did not answer thread/start.");
        await vi.waitFor(() => expect(existsSync(join(cwd, "start-requested"))).toBe(true));
        await vi.advanceTimersByTimeAsync(30_000);
        await outcome;
        writeFileSync(join(cwd, "release-response"), "");
        await vi.waitFor(() => expect(existsSync(join(cwd, "unsubscribed"))).toBe(true));
      } else if (isolated) await expect(title).resolves.toBe("Migration assessment");
      else await expect(title).rejects.toThrow("Codex CLI with isolated tool support");
    } finally {
      vi.useRealTimers();
      agent.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it("treats a Codex thread that is already gone as deleted", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-codex-delete-"));
  writeFileSync(
    join(cwd, "app-server"),
    `
    const { createInterface } = require("node:readline");
    const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
    createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
      if (method !== "thread/delete") return;
      if (params.threadId === "present") return send({id, result: {}});
      const message = params.threadId === "gone" ? "no rollout found for thread id gone" : "could not delete";
      send({id, error: {code: -32600, message}});
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  try {
    await expect(agent.deleteThread("present")).resolves.toBeUndefined();
    await expect(agent.deleteThread("gone")).resolves.toBeUndefined();
    await expect(agent.deleteThread("stuck")).rejects.toThrow("could not delete");
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
