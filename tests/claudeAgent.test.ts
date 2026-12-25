// Claude adapter: how a review turn becomes one `claude` process, using a stand-in for the SDK.

import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentConversation } from "../src/main/agents/agent";
import { ClaudeAgent } from "../src/main/agents/claudeAgent";
import { claudeOptions } from "../src/main/agents/claudeOptions";
import { defaultConfig } from "../src/main/config";

type Query = { prompt: string; options: Options };
type Script = (query: Query) => AsyncGenerator<unknown>;

const init = { type: "system", subtype: "init", session_id: "session-1" };
const done = { type: "result", subtype: "success", is_error: false, result: "Looks good" };
const conversation: AgentConversation = { prKey: "o/r#1", threadId: "", history: [] };
const settings = { ...defaultConfig().agent, ...defaultConfig().claude };

let dir: string;
let runtime: string;
let queries: Query[];
let script: Script;
let sessions: Set<string>;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "rb-claude-")));
  runtime = join(dir, "runtime");
  mkdirSync(join(runtime, ".agents", "skills", "first-look"), { recursive: true });
  writeFileSync(join(runtime, ".agents", "skills", "first-look", "SKILL.md"), "Look.");
  queries = [];
  sessions = new Set();
  script = async function* () {
    yield init;
    yield done;
  };
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function makeAgent(overrides: Partial<typeof settings> = {}, version = "2.1.358"): ClaudeAgent {
  const path = join(dir, "claude");
  writeFileSync(path, `#!/bin/sh\necho "${version} (Claude Code)"\n`);
  chmodSync(path, 0o755);
  const known = (id: string): void => {
    if (!sessions.has(id)) throw new Error(`Session ${id} not found in any project directory`);
  };
  const sdk = {
    query: (query: Query) => {
      queries.push(query);
      return script(query) as AsyncGenerator<SDKMessage>;
    },
    getSessionInfo: async (id: string) => (sessions.has(id) ? { sessionId: id } : undefined),
    archiveSession: async (id: string) => known(id),
    unarchiveSession: async (id: string) => known(id),
    deleteSession: async (id: string) => {
      known(id);
      sessions.delete(id);
    },
  };
  return new ClaudeAgent({ ...settings, ...overrides }, runtime, path, async () => sdk as never);
}

function toolUse(id: string, name = "Bash"): unknown {
  return { type: "assistant", message: { content: [{ type: "tool_use", id, name, input: {} }] } };
}

it("runs a read-only turn in a copy of the runtime that is gone afterwards", async () => {
  let workspace = "";
  script = async function* ({ options }) {
    workspace = options.cwd!;
    expect(existsSync(join(workspace, ".agents", "skills", "first-look", "SKILL.md"))).toBe(true);
    writeFileSync(join(workspace, "scratch"), "");
    yield init;
    yield done;
  };
  const onThread = vi.fn();
  const reply = await makeAgent({ sandboxMode: "read-only" }).runTurn(
    { ...conversation, onThread },
    "Review",
  );
  expect(reply).toEqual({ text: "Looks good", threadId: "session-1" });
  expect(onThread).toHaveBeenCalledWith("session-1");
  expect(workspace).not.toBe(runtime);
  expect(existsSync(workspace)).toBe(false);
  expect(existsSync(join(runtime, "scratch"))).toBe(false);

  script = async function* () {
    yield init;
    throw new Error("Claude crashed");
  };
  await expect(makeAgent({ sandboxMode: "read-only" }).runTurn(conversation, "Review")).rejects.toThrow(
    "Claude crashed",
  );
  expect(existsSync(queries[1].options.cwd!)).toBe(false);
});

it.each(["workspace-write", "danger-full-access"] as const)(
  "works in the runtime itself in %s, so written files last",
  async (sandboxMode) => {
    await makeAgent({ sandboxMode }).runTurn(conversation, "Review");
    expect(queries[0].options.cwd).toBe(runtime);
    expect(existsSync(runtime)).toBe(true);
  },
);

it("maps each sandbox mode onto Claude's own tools and sandbox", () => {
  const options = (sandboxMode: typeof settings.sandboxMode, networkAccess = false): Partial<Options> =>
    claudeOptions({ ...settings, sandboxMode, networkAccess }, "/work", ["/checkout"]);
  const readOnly = options("read-only", true);
  expect(readOnly.tools).not.toEqual(expect.arrayContaining(["Edit"]));
  expect(readOnly.tools).not.toEqual(expect.arrayContaining(["Write"]));
  expect(readOnly.sandbox).toMatchObject({
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    network: { strictAllowlist: true },
    filesystem: { denyRead: ["~/"], denyWrite: ["/checkout"] },
  });
  expect(readOnly.sandbox!.filesystem!.allowRead).toEqual(expect.arrayContaining(["/work", "/checkout"]));

  const write = options("workspace-write", true);
  expect(write.tools).toEqual(expect.arrayContaining(["Edit", "Write"]));
  expect(write.settings).toMatchObject({
    permissions: { allow: expect.arrayContaining(["Edit(//work/**)"]) },
  });
  expect(write.sandbox).toMatchObject({
    network: { allowedDomains: ["*"] },
    filesystem: { denyWrite: ["/checkout"] },
  });
  expect(options("workspace-write").sandbox).toMatchObject({ network: { strictAllowlist: true } });
  expect(options("danger-full-access")).toMatchObject({
    permissionMode: "bypassPermissions",
    sandbox: { enabled: false },
  });
});

it("resumes a session, and reports one that is missing before sending anything", async () => {
  sessions.add("session-1");
  const agent = makeAgent();
  const history = [{ role: "user" as const, body: "Earlier question" }] as AgentConversation["history"];
  await agent.runTurn({ ...conversation, threadId: "session-1", history }, "Next");
  expect(queries[0].options.resume).toBe("session-1");
  expect(queries[0].prompt).not.toContain("Earlier question");
  await expect(agent.runTurn({ ...conversation, threadId: "gone" }, "Next")).rejects.toMatchObject({
    reason: "missing",
  });
  expect(queries).toHaveLength(1);
});

it("treats deleting a missing session as done, and reports one it cannot archive", async () => {
  sessions.add("session-1");
  const agent = makeAgent();
  await agent.setThreadArchived("session-1", true);
  await agent.deleteThread("session-1");
  await agent.deleteThread("session-1");
  await expect(agent.setThreadArchived("session-1", true)).rejects.toMatchObject({
    reason: "missing",
  });
});

it("asks in ReviewBuddy when Claude asks for permission", async () => {
  const answers: unknown[] = [];
  const rule = { type: "addDirectories", directories: ["/notes"], destination: "session" };
  script = async function* ({ options }) {
    yield init;
    const ask = { signal: new AbortController().signal, toolUseID: "1", requestId: "1" };
    const suggestions = [rule, { ...rule, destination: "userSettings" }] as never;
    answers.push(
      await options.canUseTool!("Read", { file_path: "/notes/a.md" }, { ...ask, suggestions }),
      await options.canUseTool!("WebFetch", { url: "https://example.com" }, { ...ask, suggestions }),
      await options.canUseTool!("Write", { file_path: "/notes/b.md" }, ask),
    );
    yield done;
  };
  const onReadApproval = vi.fn(async () => undefined);
  const onToolApproval = vi.fn(async (_: AbortSignal, tool: string) => {
    if (tool === "Write") throw new Error("Permission denied. Do not retry.");
  });
  await makeAgent().runTurn({ ...conversation, onReadApproval, onToolApproval }, "Review");
  expect(onReadApproval).toHaveBeenCalledWith(expect.any(AbortSignal), ["/notes/a.md"], "");
  expect(onToolApproval.mock.calls.map(([, tool]) => tool)).toEqual(["WebFetch", "Write"]);
  expect(answers).toEqual([
    // Only for this session: an approval must not change the user's own settings.
    { behavior: "allow", updatedPermissions: [rule] },
    { behavior: "allow" },
    { behavior: "deny", message: "Permission denied. Do not retry." },
  ]);
});

it("stops the process when the user stops the turn", async () => {
  const stop = new AbortController();
  let aborted = false;
  script = async function* ({ options }) {
    yield init;
    const { signal } = options.abortController!;
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve());
      stop.abort(new Error("Stopped by user."));
    });
    aborted = true;
    throw new Error("Claude process aborted");
  };
  await expect(makeAgent().runTurn({ ...conversation, signal: stop.signal }, "Review")).rejects.toThrow(
    "Stopped by user.",
  );
  expect(aborted).toBe(true);
});

it("ends the turn at the tool call limit", async () => {
  script = async function* ({ options }) {
    yield init;
    yield toolUse("0", "ToolSearch");
    yield toolUse("1");
    expect(options.abortController!.signal.aborted).toBe(false);
    yield toolUse("2");
    throw new Error("Claude process aborted");
  };
  await expect(makeAgent({ maxToolCalls: 1 }).runTurn(conversation, "Review")).rejects.toThrow(
    "tool call limit of 1",
  );
});

it("runs without tools or a saved session when no tool calls are allowed", async () => {
  const reply = await makeAgent({ maxToolCalls: 0 }).runTurn(conversation, "Review");
  expect(reply.threadId).toBe("");
  expect(queries[0].options).toMatchObject({ tools: [], settingSources: [], persistSession: false });
});

it("returns the chosen reviewers as JSON", async () => {
  script = async function* () {
    yield init;
    yield { ...done, structured_output: { reviewers: ["API"] } };
  };
  const reply = await makeAgent().runTurn({ ...conversation, reviewerNames: ["API", "DB"] }, "Choose");
  expect(reply.text).toBe('{"reviewers":["API"]}');
});

it("reports a turn that Claude could not finish", async () => {
  script = async function* () {
    yield init;
    yield { ...done, is_error: true, result: "Please run /login" };
  };
  await expect(makeAgent().runTurn(conversation, "Review")).rejects.toThrow("Please run /login");
});

it("explains how to update an old CLI before sending it anything", async () => {
  await expect(makeAgent({}, "2.1.100").runTurn(conversation, "Review")).rejects.toThrow("claude update");
  expect(queries).toEqual([]);
});

it("names its own skills so that no other skill can stand in for them", () => {
  const agent = makeAgent();
  expect(agent.mentionSkill("first-look")).toBe("/reviewbuddy:first-look");
  expect(agent.mentionSkill("audit")).toBe("/audit");
});
