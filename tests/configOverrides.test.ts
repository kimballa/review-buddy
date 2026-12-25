// `-X:key=value` arguments: values are typed by the setting they change, mistakes are errors rather
// than defaults, and secrets are refused.

import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../src/core/config";
import type { AppConfig } from "../src/core/config";
import {
  applyOverrides,
  overlayConfig,
  parseOverrides,
  splitOverrideArguments,
} from "../src/core/configOverrides";

const apply = (args: string[], config: AppConfig = defaultConfig()): AppConfig =>
  applyOverrides(config, parseOverrides(args));

it("takes overrides out of the arguments, except after --", () => {
  expect(splitOverrideArguments(["start", "-X:a=1", "--json", "-X:b=2", "--", "-X:c=3"])).toEqual({
    overrides: ["-X:a=1", "-X:b=2"],
    rest: ["start", "--json", "--", "-X:c=3"],
  });
});

it("overrides text, numbers, booleans and lists, with the last value winning", () => {
  const config = apply([
    "-X:agent_platform=claude",
    "-X:claude.model=opus",
    "-X:codex.model=5",
    '-X:codex.reasoning="high"',
    "-X:poll_interval_seconds=30",
    "-X:poll_interval_seconds=45",
    "-X:agent.max_tool_calls=7",
    "-X:agent.network_access=true",
    '-X:repos."O/R".personal_code_paths=["src/"]',
    '-X:repos."O/R".working_directory=/a=b',
  ]);
  expect(config).toMatchObject({
    agentPlatform: "claude",
    claude: { model: "opus" },
    codex: { model: "5", reasoningEffort: "high" },
    pollIntervalSeconds: 45,
    agent: { maxToolCalls: 7, networkAccess: true },
    repositories: { "o/r": { personalCodePaths: ["src/"], workingDirectory: "/a=b" } },
  });
});

it("lays a config file, with any of its settings, over the config and under -X", () => {
  const directory = mkdtempSync(join(tmpdir(), "rb-overlay-"));
  const file = join(directory, "over.toml");
  const original = parseConfig(
    'theme = "dark"\n[claude]\npath = "/bin/claude"\n[repos."o/r"]\npersonal_code_paths = ["src/"]\n',
  );
  const before = structuredClone(original);
  try {
    writeFileSync(
      file,
      'cursor = "block"\n[claude]\nmodel = "opus"\n[agent]\ngithub_token = "t"\nauto_approve = true\n' +
        '[repos."O/R"]\nworking_directory = "/w"\n[[review_agents]]\nname = "DB"\ntrigger = "always"\ninstruction = "x"\n',
    );
    chmodSync(file, 0o644);
    const config = overlayConfig(original, file, parseOverrides(["-X:claude.model=sonnet"]));
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(config).toMatchObject({
      theme: "dark",
      cursor: "block",
      claude: { path: "/bin/claude", model: "sonnet" },
      agent: { githubToken: "t" },
      autoApprove: true,
      repositories: { "o/r": { personalCodePaths: ["src/"], workingDirectory: "/w" } },
      reviewAgents: [{ name: "DB" }],
    });
    expect(original).toEqual(before);
    expect(() => overlayConfig(original, join(directory, "none"), [])).toThrow("no config file");
    const { mode } = statSync(directory);
    expect(() => overlayConfig(original, directory, [])).toThrow("Could not read");
    expect(statSync(directory).mode).toBe(mode);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("keeps everything it does not name and leaves the original alone", () => {
  const original = parseConfig(
    'default_repo = "o/r"\n[agent]\ngithub_token = "t"\nmax_tool_calls = 3\n[[review_agents]]\nname = "DB"\ntrigger = "always"\ninstruction = "x"\ncodex.model = "m"\n',
  );
  const before = structuredClone(original);
  expect(apply(["-X:theme=dark", "-X:agent.max_tool_calls="], original)).toEqual({
    ...original,
    theme: "dark",
    agent: { ...original.agent, maxToolCalls: null },
  });
  expect(original).toEqual(before);
});

it("applies settings that depend on each other together", () => {
  const args = ["-X:agent.reviewer_soft_limit=9", "-X:agent.reviewer_hard_limit=10"];
  expect(apply(args)).toMatchObject({ reviewerSoftLimit: 9, reviewerHardLimit: 10 });
  expect(() => apply(args.slice(0, 1))).toThrow("Reviewer limits");
});

it.each([
  "-X",
  "-X:theme",
  "-Xtheme=dark",
  "-X:=dark",
  "-X:nope=1",
  "-X:agent=1",
  "-X:codex.nope=1",
  "-X:repos.bad.working_directory=/x",
  "-X:review_agents=[]",
  "-X:a b=1",
  "-X:agent.github_token=secret",
  "-X:agent.auto_approve=false",
])("rejects %j", (argument) => {
  expect(() => parseOverrides([argument])).toThrow();
});

it("does not repeat a rejected token", () => {
  expect(() => parseOverrides(["-X:agent.github_token=secret"])).toThrow(/^(?!.*secret).*config file/);
});

it.each([
  "-X:theme = 1\nshow_done=1",
  "-X:theme=neon",
  "-X:agent_platform=cladue",
  "-X:poll_interval_seconds=3",
  "-X:poll_interval_seconds=soon",
  "-X:show_done=yes",
  "-X:delete_after_days=-1",
  "-X:agent.max_tool_calls=-1",
  "-X:agent.sandbox_mode=none",
  "-X:default_repo=nope",
  "-X:agent.patch_temp_directory=relative",
])("rejects the value in %s", (argument) => {
  expect(() => apply([argument])).toThrow();
});
