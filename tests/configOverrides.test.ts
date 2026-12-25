// `-X:key=value` arguments: values are typed by the setting they change, mistakes are errors rather
// than defaults, and secrets are refused.

import { expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../src/core/config";
import type { AppConfig } from "../src/core/config";
import {
  applyOverrides,
  parseOverrides,
  parseOverrideToml,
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

it("reads a TOML file as overrides of only the settings it has", () => {
  const original = parseConfig('theme = "dark"\n[claude]\npath = "/bin/claude"\n');
  const overrides = parseOverrideToml(`
    default_repo = "o/r"
    show_done = false
    [claude]
    model = "opus"
    [agent]
    max_tool_calls = ""
    [repos."O/R"]
    personal_code_paths = ["src/", "a=b"]
    working_directory = """/two
lines"""
  `);
  expect(applyOverrides(original, overrides)).toEqual({
    ...original,
    defaultRepo: "o/r",
    showDone: false,
    claude: { ...original.claude, model: "opus" },
    repositories: { "o/r": { personalCodePaths: ["src/", "a=b"], workingDirectory: "/two\nlines" } },
  });
});

it.each([
  "nope = 1",
  '[agent]\ngithub_token = "secret"',
  "[agent]\nauto_approve = false",
  '[[review_agents]]\nname = "DB"',
  "theme = 2026-01-01",
  'show_done = "true"',
  "[codex]\nmodel = 5",
])("rejects a file with %j", (text) => {
  expect(() => applyOverrides(defaultConfig(), parseOverrideToml(text))).toThrow();
});

it("does not repeat the contents of a file that is not TOML", () => {
  expect(() => parseOverrideToml('github_token = "secret')).toThrow(/^(?!.*secret).*not valid TOML/);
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
