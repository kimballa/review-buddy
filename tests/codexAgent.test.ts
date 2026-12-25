import { expect, it, vi } from "vitest";
import { CodexAgent } from "../src/main/agents/codexAgent";
import { parseConfig } from "../src/main/config";

vi.mock("../src/main/toolPaths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/main/toolPaths")>()),
  resolveCodexPath: () => ({ ok: true, source: "sdk" }),
}));

const startThread = vi.hoisted(() =>
  vi.fn(() => ({
    runStreamed: async () => ({
      events: (async function* () {
        yield { type: "item.completed", item: { type: "reasoning", text: "Checking the diff." } };
        yield { type: "item.completed", item: { type: "agent_message", text: "ok" } };
      })(),
    }),
  })),
);
vi.mock("@openai/codex-sdk", () => ({
  Codex: class {
    startThread = startThread;
  },
}));

it("inherits each model setting independently without changing later main turns", async () => {
  const config = parseConfig('model = "main"\nreasoning = "medium"');
  const agent = new CodexAgent({ ...config.agent, ...config.codex }, "runtime", process.execPath);
  const context = { prKey: "o/r#1", threadId: "", history: [] };
  const onReasoning = vi.fn();
  const reply = await agent.runTurn({ ...context, model: "other", reasoning: "", onReasoning }, "review");
  expect(onReasoning).toHaveBeenCalledWith("Checking the diff.");
  expect(reply.text).toBe("ok");
  await agent.runTurn({ ...context, model: "", reasoning: "high" }, "review");
  await agent.runTurn(context, "main");
  await new CodexAgent(parseConfig("").agent, "runtime", process.execPath).runTurn(context, "defaults");
  expect(startThread).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ model: "other", modelReasoningEffort: "medium" }),
  );
  expect(startThread).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ model: "main", modelReasoningEffort: "high" }),
  );
  expect(startThread).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ model: "main", modelReasoningEffort: "medium" }),
  );
  expect(startThread).toHaveBeenNthCalledWith(4, expect.not.objectContaining({ model: expect.any(String) }));
  expect(startThread).toHaveBeenNthCalledWith(
    4,
    expect.objectContaining({
      workingDirectory: "runtime",
      sandboxMode: "read-only",
      approvalPolicy: "never",
      skipGitRepoCheck: true,
    }),
  );
  expect(startThread).toHaveBeenNthCalledWith(
    4,
    expect.not.objectContaining({ modelReasoningEffort: expect.any(String) }),
  );
});

it("explains how to enable tools when only the SDK fallback is available", async () => {
  const agent = new CodexAgent(parseConfig("").agent, "runtime");
  await expect(
    agent.runTurn(
      {
        prKey: "o/r#7",
        threadId: "",
        history: [],
        tools: { specs: [{ name: "ListIssues", description: "", inputSchema: {} }], call: async () => [] },
      },
      "review",
    ),
  ).rejects.toThrow(/App Server.*\[codex\] path/);
});
