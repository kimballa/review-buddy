// The configured platform chooses the agent. Without a usable choice no provider may receive any code.

import { expect, it } from "vitest";
import type { AgentConversation } from "../src/core/agents/agent";
import { defaultConfig } from "../src/core/config";
import { createAgent } from "../src/core/serviceHost";
import type { ServiceFiles } from "../src/core/serviceHost";

const files = { runtime: "/runtime", packagedRuntime: "/runtime" } as ServiceFiles;
const conversation: AgentConversation = { prKey: "o/r#1", threadId: "", history: [] };

it("runs the configured platform", () => {
  expect(createAgent(defaultConfig(), files).name).toBe("Codex");
  expect(createAgent({ ...defaultConfig(), agentPlatform: "claude" }, files).name).toBe("Claude");
  expect(createAgent({ ...defaultConfig(), agentPlatform: "fake" }, files).name).toBe("FakeAgent");
});

it("refuses turns when the platform is unknown", async () => {
  const agent = createAgent({ ...defaultConfig(), agentPlatform: "unknown" }, files);
  await expect(agent.runTurn(conversation, "Review")).rejects.toThrow(/could not load its config/);
});
