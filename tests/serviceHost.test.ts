// The configured platform chooses the agent. Without a usable choice no provider may receive any code.

import { expect, it } from "vitest";
import type { AgentConversation } from "../src/main/agents/agent";
import { defaultConfig } from "../src/main/config";
import { createAgent } from "../src/main/serviceHost";
import type { ServiceFiles } from "../src/main/serviceHost";

const files = { runtime: "/runtime", packagedRuntime: "/runtime" } as ServiceFiles;
const conversation: AgentConversation = { prKey: "o/r#1", threadId: "", history: [] };

it("runs the configured platform", () => {
  expect(createAgent(defaultConfig(), files).name).toBe("Codex");
  expect(createAgent({ ...defaultConfig(), agentPlatform: "fake" }, files).name).toBe("FakeAgent");
});

it.each([
  ["unknown", /could not load its config/],
  ["claude", /cannot run Claude yet/],
] as const)("refuses turns when the platform is %s", async (agentPlatform, reason) => {
  const agent = createAgent({ ...defaultConfig(), agentPlatform }, files);
  await expect(agent.runTurn(conversation, "Review")).rejects.toThrow(reason);
});
