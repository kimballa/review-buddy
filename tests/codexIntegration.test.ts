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

it.skipIf(!cli || process.platform === "win32")(
  "reads a new patch and plugin reference in a resumed sandbox without granting other access",
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "rb-live-skill-read-")));
    const cwd = join(root, "runtime");
    const codexDirectory = join(root, "codex");
    const marketplace = join(root, ".agents", "plugins");
    const plugin = join(root, "audit");
    const sourceSkill = join(plugin, "skills", "audit");
    const stateFile = join(codexDirectory, "state.txt");
    const patchDirectory = join(root, "patches");
    const patchFile = join(patchDirectory, "review.patch");
    let reference: string | undefined;
    let shellOutput: unknown;
    const model = createServer(async (request, response) => {
      const data: Buffer[] = [];
      for await (const chunk of request) data.push(chunk);
      const { input } = JSON.parse(Buffer.concat(data).toString("utf8"));
      const hasOutput = (id: string): boolean =>
        input.some(
          (item: { type: string; call_id: string }) =>
            item.type === "function_call_output" && item.call_id === id,
        );
      const call = (name: string, args: object, namespace?: string): void => {
        const item = {
          type: "function_call",
          id: "fc_" + name,
          call_id: name,
          status: "completed",
          name,
          namespace,
          arguments: JSON.stringify(args),
        };
        response.write(
          `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", item })}\n\n`,
        );
      };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      if (reference) {
        if (hasOutput("exec_command")) {
          shellOutput = input.find(
            (item: { call_id?: string; type: string }) =>
              item.type === "function_call_output" && item.call_id === "exec_command",
          )?.output;
        } else if (hasOutput("request_permissions")) {
          const quote = (path: string): string => "'" + path.replaceAll("'", "'\\''") + "'";
          call("exec_command", {
            cmd: [
              `cat ${quote(reference)}`,
              `cat ${quote(patchFile)}`,
              `if (printf changed >> ${quote(reference)}) 2>/dev/null; then exit 2; fi`,
              `if cat ${quote(stateFile)} >/dev/null 2>&1; then exit 3; fi`,
              `if (printf changed >> ${quote(patchFile)}) 2>/dev/null; then exit 4; fi`,
              "printf 'BOUNDARY_OK\\n'",
            ].join("\n"),
          });
        } else {
          call(
            "request_permissions",
            { permissions: { file_system: { read: [reference], write: [reference] } } },
            "permissions",
          );
        }
      }
      response.end(
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp","output":[],"status":"completed","usage":null}}\n\n',
      );
    });
    mkdirSync(cwd);
    mkdirSync(codexDirectory);
    const agent = new CodexAgent(defaultConfig().agent, cwd, cli);
    try {
      await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
      const addr = model.address();
      if (!addr || typeof addr === "string") throw Error("Missing model port");
      vi.stubEnv("CODEX_HOME", codexDirectory);
      vi.stubEnv("HOME", root);
      writeFileSync(
        join(codexDirectory, "config.toml"),
        `model_provider="stub"\nmodel="gpt-5.4"\n[model_providers.stub]\nname="stub"\nbase_url="http://127.0.0.1:${addr.port}/v1"\nwire_api="responses"\n`,
      );
      writeFileSync(stateFile, "Unrelated synthetic state");
      const onReadApproval = vi.fn(async () => {
        throw new Error("Unexpected manual approval");
      });
      const conversation = { prKey: "o/r#1", threadId: "", history: [], onReadApproval };
      const first = await agent.runTurn(conversation, "Start the review before the plugin exists.");

      mkdirSync(marketplace, { recursive: true });
      mkdirSync(sourceSkill, { recursive: true });
      writeFileSync(
        join(marketplace, "marketplace.json"),
        JSON.stringify({
          name: "rb-test",
          plugins: [
            {
              name: "audit",
              source: { source: "local", path: "./audit" },
              policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
              category: "Productivity",
            },
          ],
        }),
      );
      mkdirSync(join(plugin, ".codex-plugin"));
      writeFileSync(
        join(plugin, ".codex-plugin", "plugin.json"),
        '{"name":"audit","version":"1.0.0","skills":"./skills"}',
      );
      writeFileSync(
        join(sourceSkill, "SKILL.md"),
        "---\nname: audit\ndescription: Synthetic audit skill\n---\n",
      );
      writeFileSync(join(sourceSkill, "reference.md"), "PLUGIN_REFERENCE\n");
      execFileSync(cli!, ["plugin", "marketplace", "add", root, "--json"], { cwd, stdio: "pipe" });
      execFileSync(cli!, ["plugin", "add", "audit@rb-test", "--json"], { cwd, stdio: "pipe" });
      const installed = [...(await agent.listSkills(true)).values()].find((path) =>
        path?.includes(join("plugins", "cache", "rb-test", "audit")),
      );
      expect(installed).toBeTruthy();
      reference = resolve(installed!, "../reference.md");
      mkdirSync(patchDirectory);
      writeFileSync(patchFile, "FULL_PATCH\n");
      await agent.runTurn(
        { ...conversation, threadId: first.threadId, patchDirectories: [patchDirectory] },
        "Use the patch and installed plugin reference.",
      );
      expect(onReadApproval).not.toHaveBeenCalled();
      expect(JSON.stringify(shellOutput)).toContain("PLUGIN_REFERENCE");
      expect(JSON.stringify(shellOutput)).toContain("FULL_PATCH");
      expect(JSON.stringify(shellOutput)).toContain("BOUNDARY_OK");
    } finally {
      agent.close();
      model.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  30000,
);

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
