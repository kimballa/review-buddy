import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexAgent } from "../src/main/agents/codexAgent";
import type { AgentConversation, NativeReviewerEvent } from "../src/main/agents/agent";
import { parseConfig } from "../src/main/config";

it.each(["recreate", "start", "metadata", "neither"] as const)(
  "recovers after deleting the project (failure at %s)",
  async (failsAt) => {
    const cwd = mkdtempSync(join(tmpdir(), "rb-app-server-"));
    writeFileSync(
      join(cwd, "app-server"),
      `
    const { createInterface } = require("node:readline");
    const assert = require("node:assert/strict");
    assert.ok(process.argv.includes("features.multi_agent=false"));
    assert.ok(process.argv.includes("features.multi_agent_v2=false"));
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
      parseConfig('model = "fake-model"').agent,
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
        tools: { specs: [{ name: "ListIssues" }], call: async () => [++calls] },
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

it("routes manual and automatic reads on the same thread and shows their activity", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-read-approval-"));
  const checkout = join(cwd, "checkout");
  mkdirSync(checkout);
  writeFileSync(
    join(cwd, "app-server"),
    `
    const assert = require("node:assert/strict");
    const { realpathSync } = require("node:fs");
    let previousReviewer = "user";
    let previousProfile = "reviewbuddy";
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    const event = (method, params) => send({method, params});
    require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
      const {id, method, params, result} = JSON.parse(line);
      if (method === "initialize") send({id, result: {}});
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
      if (method === "model/list") send({id, result: {data: [
        {model: "cli-default", isDefault: true, defaultReasoningEffort: "medium"},
      ]}});
      if (method === "turn/start") {
        const auto = params.input[0].text.startsWith("Auto review");
        const full = params.input[0].text.startsWith("Full access");
        assert.equal(params.approvalsReviewer, auto ? "auto_review" : "user");
        assert.equal(params.permissions, auto ? "reviewbuddy-network" : full ? ":danger-full-access" : "reviewbuddy");
        previousReviewer = params.approvalsReviewer;
        previousProfile = params.permissions;
        if (full) {
          assert.equal(params.approvalPolicy, "never");
          send({id, result: {turn: {id: "current"}}});
          event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
          return;
        }
        if (auto) {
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
        if (previousReviewer === "auto_review") {
          event("item/autoApprovalReview/started", {threadId: "main", turnId: "current"});
          event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
          return;
        }
        event("item/started", {threadId: "main", turnId: "current", item: {
          type: "commandExecution", commandActions: [{type: "search", query: "secret"}],
        }});
        event("thread/started", {thread: {id: "specialist", parentThreadId: "main"}});
        event("item/started", {threadId: "specialist", turnId: "child", item: {type: "mcpToolCall", tool: "ReadFile"}});
        send({id: "read", method: "item/permissions/requestApproval", params: {
          threadId: "specialist", turnId: "child", permissions: {
            network: {enabled: true},
            fileSystem: {read: ["/external/notes.md", "relative"], write: ["/external"]},
          },
        }});
      }
      if (id === "read") {
        assert.deepEqual(result, {scope: "turn", permissions: {fileSystem: {read: ["/external/notes.md"], write: null}}});
        event("turn/completed", {threadId: "main", turn: {id: "current", status: "completed"}});
      }
    });
    `,
  );
  const agent = new CodexAgent(parseConfig("").agent, cwd, process.execPath);
  const mainTools: string[] = [];
  const childTools: NativeReviewerEvent[] = [];
  const approvals: unknown[] = [];
  try {
    const conversation: AgentConversation = {
      prKey: "o/r#7",
      threadId: "",
      history: [],
      workingDirectory: checkout,
      onTool: (description) => mainTools.push(description),
      onNativeReviewer: (event) => {
        if (event.tool) childTools.push(event);
      },
      onReadApproval: async (_, detail, threadId) => {
        approvals.push({ detail, threadId });
      },
    };
    const { threadId } = await agent.runTurn(conversation, "Review");
    expect(mainTools).toEqual(["Searching files."]);
    expect(childTools).toEqual([
      { threadId: "specialist", tool: "Calling ReadFile." },
      { threadId: "specialist", tool: "Requested filesystem read access." },
    ]);
    expect(approvals).toEqual([{ detail: "/external/notes.md", threadId: "specialist" }]);
    await agent.runTurn(
      {
        ...conversation,
        threadId,
        autoApprove: true,
        settings: {
          model: "next-model",
          reasoningEffort: "high",
          sandboxMode: "workspace-write",
          networkAccess: true,
        },
      },
      "Auto review",
    );
    expect(mainTools.at(-1)).toBe("Codex is reviewing a permission request.");
    expect(approvals).toHaveLength(1);
    await agent.runTurn(
      {
        ...conversation,
        threadId,
        settings: { model: "", reasoningEffort: "", sandboxMode: "danger-full-access", networkAccess: false },
      },
      "Full access",
    );
    await agent.runTurn({ ...conversation, threadId, autoApprove: false }, "Review manually again");
    expect(approvals).toHaveLength(2);
  } finally {
    agent.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
