// Run after pnpm build with REVIEWBUDDY_TEST_CODEX pointing to a local Codex CLI.
// Only the isolated profile and synthetic prompts reach the loopback model.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexAgent } from "../src/main/agents/codexAgent";
import { defaultConfig } from "../src/main/config";
import { registerMcp } from "../src/main/mcp/mcpSetup";
import { Store } from "../src/main/store";

const cli = process.env.REVIEWBUDDY_TEST_CODEX;
it.skipIf(!cli)(
  "keeps the registered inbox external and injects only the selected skill into the model request",
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "rb-live-codex-")));
    const cwd = join(root, "runtime");
    mkdirSync(cwd);
    const requests: string[] = [];
    const model = createServer((request, response) => {
      let data = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => (data += chunk));
      request.on("end", () => {
        requests.push(data);
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.end(
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp","output":[],"status":"completed","usage":null}}\n\n',
        );
      });
    });
    const agent = new CodexAgent(defaultConfig().agent, cwd, cli);
    try {
      await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
      const addr = model.address();
      if (!addr || typeof addr === "string") throw Error("Missing model port");
      vi.stubEnv("CODEX_HOME", root);
      vi.stubEnv("HOME", root);
      vi.stubEnv("XDG_DATA_HOME", join(root, "app-data"));
      for (const name of ["allowed", "quoted", "disabled"]) {
        const dir = join(name === "allowed" ? join(cwd, ".agents") : root, "skills", name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "SKILL.md"),
          `---\nname: ${name}\ndescription: Test ${name}\n---\nINJECTED_${name}`,
        );
      }
      writeFileSync(
        join(root, "config.toml"),
        `model_provider="stub"
model="gpt-5.4"
[model_providers.stub]
name="stub"
base_url="http://127.0.0.1:${addr.port}/v1"
wire_api="responses"
[[skills.config]]
path="${root}/skills/disabled/SKILL.md"
enabled=false
`,
      );
      const file = join(root, "app-data", "ReviewBuddy", "state.sqlite");
      mkdirSync(join(root, "app-data", "ReviewBuddy"), { recursive: true });
      const store = await Store.open(file);
      const pr = store.insertPr({ repo: "o/r", number: 1, state: "open", title: "", author: "", url: "" });
      store.addMessage(pr.key, "agent", "EXTERNAL_ONLY");
      store.close();
      await registerMcp("codex", cli!, file, false, new AbortController().signal, resolve("out/main"));
      const skills = await agent.listSkills(true);
      expect(skills.get("disabled")).toBeNull();
      expect(skills.get("quoted")).toBeTruthy();
      expect(skills.get("allowed")).toBeTruthy();
      const quoted = skills.get("quoted");
      await agent.runTurn(
        {
          prKey: pr.key,
          threadId: "",
          history: [{ id: 1, prKey: pr.key, role: "user", createdAt: "", body: "$quoted" }],
          skills: [{ name: "allowed", path: skills.get("allowed")! }],
        },
        "$allowed \n```diff\n+$quoted\n```\n[$quoted](" + quoted + ")",
      );
      expect(requests.join("")).toContain("INJECTED_allowed");
      expect(requests.join("")).not.toContain("INJECTED_quoted");
      expect(requests.join("")).not.toContain("list_subagents");
      vi.stubEnv("XDG_DATA_HOME", join(root, "other"));
      const entry = JSON.parse(
        execFileSync(cli!, ["mcp", "get", "reviewbuddy", "--json"], { encoding: "utf8", cwd }),
      );
      expect(entry.enabled).toBe(true);
      const input =
        [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          },
          { method: "notifications/initialized" },
          { id: 2, method: "tools/call", params: { name: "latest_analysis", arguments: { pr: pr.key } } },
        ]
          .map((request) => JSON.stringify({ jsonrpc: "2.0", ...request }))
          .join("\n") + "\n";
      expect(
        execFileSync(entry.transport.command, entry.transport.args, { cwd, input, encoding: "utf8" }),
      ).toContain("EXTERNAL_ONLY");
    } finally {
      agent.close();
      model.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  30000,
);
