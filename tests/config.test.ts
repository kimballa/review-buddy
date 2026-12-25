// Config and paths: XDG roots resolve with the ReviewBuddy folder (ignoring relative overrides),
// TOML parsing applies defaults and validation, rendered config (including saved window bounds)
// round-trips (including [tools] paths and the reduced-motion override, whose absence or empty
// value means "follow the OS"), and saving re-reads the file (keeping hand edits) but refuses to overwrite a file
// that is not valid TOML.

import {
  chmodSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ConfigFile,
  applyConfigChange,
  applySettings,
  defaultConfig,
  parseConfig,
  renderConfig,
  settingsView,
} from "../src/core/config";
import type { AppConfig } from "../src/core/config";
import { resolveAppPaths } from "../src/core/paths";

vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, fsyncSync: vi.fn(fs.fsyncSync) };
});

describe("resolveAppPaths", () => {
  const root = process.platform === "win32" ? "C:\\" : "/";
  const home = join(root, "home", "u");

  it("uses ~/.config and ~/.local/share by default", () => {
    expect(resolveAppPaths({}, home)).toEqual({
      configDir: join(home, ".config", "ReviewBuddy"),
      configFile: join(home, ".config", "ReviewBuddy", "config.toml"),
      dataDir: join(home, ".local", "share", "ReviewBuddy"),
      databaseFile: join(home, ".local", "share", "ReviewBuddy", "state.sqlite"),
    });
  });

  it("honors absolute XDG overrides and ignores relative ones", () => {
    const configRoot = join(root, "cfg");
    const paths = resolveAppPaths({ XDG_CONFIG_HOME: configRoot, XDG_DATA_HOME: "relative/data" }, home);
    expect(paths.configFile).toBe(join(configRoot, "ReviewBuddy", "config.toml"));
    expect(paths.dataDir).toBe(join(home, ".local", "share", "ReviewBuddy"));
  });
});

describe("config TOML", () => {
  it("defaults to a two-minute permission timeout and round-trips overrides", () => {
    expect(parseConfig("").permissionPanelTimeout).toBe(120);
    for (const seconds of [0, 30]) {
      const config = parseConfig(`[agent]\npermission_panel_timeout = ${seconds}`);
      expect(parseConfig(renderConfig(config)).permissionPanelTimeout).toBe(seconds);
    }
    expect(parseConfig("[agent]\npermission_panel_timeout = -1").permissionPanelTimeout).toBe(120);
  });

  it("caps file intervals at one day and rejects oversized edits and saved proposals", () => {
    const config = defaultConfig();
    expect(parseConfig("poll_interval_seconds = 2592000").pollIntervalSeconds).toBe(86400);
    expect(applyConfigChange(config, "poll_interval_seconds", 86400).pollIntervalSeconds).toBe(86400);
    expect(() => applySettings(config, { pollIntervalSeconds: 86401 })).toThrow("24 hours");
    expect(() => applyConfigChange(config, "poll_interval_seconds", 2592000)).toThrow("24 hours");
  });

  it("applies defaults and validates values", () => {
    const config: AppConfig = parseConfig(
      'theme = "neon"\npoll_interval_seconds = 3\n[agent]\nkind = "fake"\n[repos."O/R"]\npersonal_code_paths = ["a/", 4]\n',
    );
    expect(config.theme).toBe("system");
    expect(config.cursor).toBe("bar");
    expect(config.showDone).toBe(true);
    expect(config.autoApprove).toBe(false);
    expect(parseConfig('cursor = "invalid"').cursor).toBe("bar");
    expect(config.pollIntervalSeconds).toBe(15);
    expect(config.repositories).toEqual({ "o/r": { personalCodePaths: ["a/"], workingDirectory: "" } });
    expect(config.agentPlatform).toBe("fake");
    expect(config.agent.sandboxMode).toBe("read-only");
    expect(config.agent.networkAccess).toBe(false);
    expect(config.prefersReducedMotion).toBeUndefined();
    expect(parseConfig('prefers_reduced_motion = ""\n').prefersReducedMotion).toBeUndefined();
    expect(parseConfig("prefers_reduced_motion = false\n").prefersReducedMotion).toBe(false);
  });

  it("reads settings from before platforms existed as Codex settings and saves the new layout", () => {
    const oldest = '[agent]\nmodel = "old"\nreasoning_effort = "low"\n[tools]\ncodex_path = "/bin/codex"\n';
    expect(parseConfig(oldest).codex).toEqual({ path: "/bin/codex", model: "old", reasoningEffort: "low" });
    const reviewer =
      '[[review_agents]]\nname = "DB"\ntrigger = "always"\ninstruction = "x"\nmodel = "m"\nreasoning = "high"\n';
    const config = parseConfig('model = "main"\nreasoning = "medium"\n' + oldest + reviewer);
    expect(config).toMatchObject({
      agentPlatform: "codex",
      codex: { path: "/bin/codex", model: "main", reasoningEffort: "medium" },
      claude: { path: "", model: "", reasoningEffort: "" },
      reviewAgents: [{ codex: { model: "m", reasoning: "high" }, claude: { model: "", reasoning: "" } }],
    });
    const rendered = renderConfig(config);
    expect(rendered).not.toMatch(/codex_path|reasoning_effort|^kind/m);
    expect(parseConfig(rendered)).toEqual(config);
  });

  it("prefers a platform table over the keys it replaced, even when blank", () => {
    const config = parseConfig('model = "old"\n[codex]\nmodel = ""\n[tools]\ncodex_path = "/old"\n');
    expect(config.codex).toEqual({ path: "/old", model: "", reasoningEffort: "" });
  });

  it("reads github_adapter, defaulting to gh, and refuses other values", () => {
    expect(parseConfig("").githubAdapter).toBe("gh");
    expect(parseConfig('github_adapter = "claude-cloud"').githubAdapter).toBe("claude-cloud");
    expect(() => parseConfig('github_adapter = "rest"')).toThrow('must be "gh" or "claude-cloud"');
  });

  it("rejects an unknown platform instead of choosing one", () => {
    expect(parseConfig('agent_platform = "claude"').agentPlatform).toBe("claude");
    for (const value of ['"cladue"', '""', "1"]) {
      expect(() => parseConfig("agent_platform = " + value)).toThrow('must be "codex" or "claude"');
    }
  });

  it("assigns legacy paths to the default repo and keeps unassigned paths for manual migration", () => {
    const legacy = 'personal_code_paths = ["legacy/"]\n';
    const scoped = parseConfig(legacy + 'default_repo = "O/R"\n');
    expect(scoped.repositories["o/r"].personalCodePaths).toEqual(["legacy/"]);
    expect(renderConfig(scoped)).toContain('[repos."o/r"]\npersonal_code_paths =');
    expect(renderConfig(scoped).split("[window]")[0]).not.toContain("personal_code_paths");
    expect(
      parseConfig(legacy + 'default_repo = "o/r"\n[repos."o/r"]\npersonal_code_paths = []').repositories[
        "o/r"
      ].personalCodePaths,
    ).toEqual([]);

    const unassigned = parseConfig(legacy);
    expect(unassigned.repositories).toEqual({});
    expect(parseConfig(renderConfig(unassigned)).unassignedPersonalCodePaths).toEqual(["legacy/"]);
  });

  it("loads a checkout configured without personal code paths", () => {
    const config = parseConfig('[repos."O/R"]\nworking_directory = "/repo/checkout"');
    expect(config.repositories).toEqual({
      "o/r": { personalCodePaths: [], workingDirectory: "/repo/checkout" },
    });
    expect(parseConfig(renderConfig(config))).toEqual(config);
  });

  it("keeps Done PRs for 30 days unless configured, and forever for empty or bad values", () => {
    expect(parseConfig("").deleteAfterDays).toBe(30);
    expect(parseConfig("delete_after_days = 7").deleteAfterDays).toBe(7);
    for (const value of ["0", '""', "-1", "1.5", '"soon"']) {
      expect(parseConfig("delete_after_days = " + value).deleteAfterDays).toBe(0);
    }
    const config = defaultConfig();
    expect(applySettings(config, { deleteAfterDays: null }).deleteAfterDays).toBe(0);
    expect(applySettings(config, { deleteAfterDays: 5 }).deleteAfterDays).toBe(5);
    expect(() => applySettings(config, { deleteAfterDays: -1 })).toThrow("whole number of days");
  });

  it("round-trips through renderConfig", () => {
    const config: AppConfig = applyConfigChange(
      {
        ...defaultConfig(),
        defaultRepo: "o/r",
        theme: "dark",
        cursor: "underscore",
        showDone: false,
        prefersReducedMotion: true,
        window: { listWidth: 300, width: 1400, height: 900, x: -20, y: 40, maximized: true },
        agentPlatform: "claude",
        codex: { path: "~/bin/codex", model: "codex-model", reasoningEffort: "high" },
        claude: { path: "/opt/claude", model: "claude-model", reasoningEffort: "max" },
        reviewAgents: [
          {
            repo: "",
            name: "Docs",
            trigger: "always",
            instruction: "Check docs.",
            codex: { model: "", reasoning: "" },
            claude: { model: "", reasoning: "" },
          },
          {
            repo: "o/r",
            name: "DB",
            trigger: "always",
            instruction: 'Check "locks".',
            codex: { model: "codex-model", reasoning: "" },
            claude: { model: "", reasoning: "low" },
          },
        ],
        tools: { ghPath: "/opt/homebrew/bin/gh" },
      },
      "personal_code_paths",
      ["src/backend/", 'quote"d'],
      "O/R",
    );
    expect(parseConfig(renderConfig(config))).toEqual(config);
    expect(parseConfig(renderConfig(defaultConfig()))).toEqual(defaultConfig());
  });
});

describe("ConfigFile.update", () => {
  function withFile(run: (path: string) => void): void {
    const dir: string = mkdtempSync(join(tmpdir(), "rb-config-"));
    try {
      run(join(dir, "config.toml"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("applies the change on top of hand edits made after load", () => {
    withFile((path: string) => {
      const file: ConfigFile = new ConfigFile(path);
      file.load();
      writeFileSync(
        path,
        renderConfig({
          ...defaultConfig(),
          defaultRepo: "o/r",
          repositories: { "o/r": { personalCodePaths: ["a/"], workingDirectory: "" } },
        }),
      );
      const next: AppConfig = file.update((fresh) => ({ ...fresh, theme: "dark" }));
      expect(next).toMatchObject({
        defaultRepo: "o/r",
        repositories: { "o/r": { personalCodePaths: ["a/"], workingDirectory: "" } },
        theme: "dark",
      });
      expect(parseConfig(readFileSync(path, "utf8"))).toEqual(next);
    });
  });

  it.each([
    { installed: ["claude"], platform: "claude" },
    { installed: ["codex"], platform: "codex" },
    { installed: ["codex", "claude"], platform: "codex" },
    { installed: [], platform: "codex" },
  ])("starts a new config with $platform when $installed is installed", ({ installed, platform }) => {
    withFile((path) => {
      const bin = join(dirname(path), "bin");
      mkdirSync(bin);
      for (const name of installed) writeFileSync(join(bin, name), "", { mode: 0o755 });
      vi.stubEnv("PATH", bin);
      try {
        expect(new ConfigFile(path).load().agentPlatform).toBe(platform);
        expect(new ConfigFile(path).read().agentPlatform).toBe(platform);
        // Only a new file depends on what is installed.
        new ConfigFile(path).save(defaultConfig());
        expect(new ConfigFile(path).load().agentPlatform).toBe("codex");
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it("refuses to overwrite an invalid file and reports why", () => {
    withFile((path: string) => {
      writeFileSync(path, 'default_repo = "o/r"\npersonal_code_paths = [\n');
      const file: ConfigFile = new ConfigFile(path);
      expect(file.load()).toEqual({ ...defaultConfig(), agentPlatform: "unknown" });
      expect(file.loadError).toContain("not valid TOML");
      expect(() => file.update((fresh) => ({ ...fresh, theme: "dark" }))).toThrow(/not valid TOML/);
      expect(readFileSync(path, "utf8")).toBe('default_repo = "o/r"\npersonal_code_paths = [\n');
    });
  });

  it("keeps the agent off and names the key when the platform is misspelled", () => {
    withFile((path) => {
      writeFileSync(path, 'agent_platform = "cladue"\n');
      const file = new ConfigFile(path);
      expect(file.load().agentPlatform).toBe("unknown");
      expect(file.loadError).toContain("agent_platform must be");
      expect(() => file.update((fresh) => fresh)).toThrow("agent_platform must be");
    });
  });

  it("keeps the original config if syncing the replacement fails", () => {
    withFile((path) => {
      const file = new ConfigFile(path);
      const original = file.load();
      const contents = readFileSync(path, "utf8");
      vi.mocked(fsyncSync).mockImplementationOnce(() => {
        throw new Error("Simulated write failure");
      });
      expect(() => file.save({ ...original, autoApprove: true })).toThrow("Simulated write failure");
      expect(readFileSync(path, "utf8")).toBe(contents);
      expect(readdirSync(dirname(path))).toEqual(["config.toml"]);
    });
  });

  it.each(["existing", "missing"])("writes through relative and absolute links to a %s target", (state) => {
    withFile((path) => {
      const managed = join(dirname(path), "managed");
      const link = join(managed, "current.toml");
      const target = join(managed, "settings.toml");
      mkdirSync(managed);
      if (state === "existing") new ConfigFile(target).save({ ...defaultConfig(), autoApprove: true });
      symlinkSync(target, link);
      symlinkSync("managed/current.toml", path);

      const file = new ConfigFile(path);
      expect(file.load().autoApprove).toBe(state === "existing");
      file.update((fresh) => ({ ...fresh, window: { ...fresh.window, x: 20 } }));
      expect(readlinkSync(path)).toBe("managed/current.toml");
      expect(readlinkSync(link)).toBe(target);
      expect(new ConfigFile(target).read().window.x).toBe(20);
      expect(statSync(target).mode & 0o777).toBe(0o600);

      new ConfigFile(target).update((fresh) => ({ ...fresh, autoApprove: false }));
      expect(file.read().autoApprove).toBe(false);
    });
  });

  it.each(["managed.toml/", "missing.toml/"])("refuses to write through a link to %s", (target) => {
    withFile((path) => {
      const directory = dirname(path);
      const managed = join(directory, "managed.toml");
      const original = "[agent]\nauto_approve = true\n";
      writeFileSync(managed, original);
      symlinkSync(target, path);

      const file = new ConfigFile(path);
      expect(file.load()).toEqual({ ...defaultConfig(), agentPlatform: "unknown" });
      expect(file.loadError).toContain("Could not read");
      expect(() => file.update((fresh) => ({ ...fresh, autoApprove: false }))).toThrow("Could not read");
      expect(() => file.save(defaultConfig())).toThrow("ends with a directory separator");
      expect(readFileSync(managed, "utf8")).toBe(original);
      expect(readlinkSync(path)).toBe(target);
      expect(readdirSync(directory).sort()).toEqual(["config.toml", "managed.toml"]);
    });
  });
});

it("merges edited settings without exposing the stored token or losing other config", () => {
  const config = parseConfig(`
reviewer_login = "manual"
show_done = false

[agent]
github_token = "saved-token"

[repos."o/r"]
personal_code_paths = ["src/"]
working_directory = "/remove/checkout"

[[repos."o/r".review_agents]]
name = "Docs"
trigger = "always"
instruction = "Review the docs."
`);
  const view = settingsView(config, ["O/R", "team/pr"]);
  expect(view.hasGithubToken).toBe(true);
  expect(JSON.stringify(view)).not.toContain("saved-token");
  const checkout = realpathSync(tmpdir());
  const edited = applySettings(config, {
    prefersReducedMotion: true,
    repositories: {
      "o/r": null,
      "new/empty": { personalCodePaths: [], workingDirectory: ` ${checkout} ` },
    },
  });
  const saved = parseConfig(renderConfig(edited));
  expect(saved).toMatchObject({
    reviewerLogin: "manual",
    prefersReducedMotion: true,
    agent: { githubToken: "saved-token" },
    repositories: { "new/empty": { personalCodePaths: [], workingDirectory: checkout } },
    reviewAgents: config.reviewAgents,
    showDone: false,
  });
  expect(saved.repositories).not.toHaveProperty(["o/r"]);
  expect(applySettings(saved, { githubToken: "" }).agent.githubToken).toBe("");
  expect(() => applySettings(saved, { pollIntervalSeconds: 3 })).toThrow("poll interval");
  expect(() => applySettings(saved, { autoApprove: "true" })).toThrow("Auto mode");
  expect(() => applySettings(saved, { repositories: { invalid: [] } })).toThrow("owner/repo");
  expect(() =>
    applySettings(saved, { repositories: { "o/r": { personalCodePaths: [], workingDirectory: 1 } } }),
  ).toThrow("Working directory must be text");
});

it("keeps config files private and omits TOML values from parse errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "rb-config-mode-"));
  const path = join(dir, "config.toml");
  const file = new ConfigFile(path);
  const config = parseConfig('[agent]\ngithub_token = "sensitive-custom-token"');
  try {
    file.save(config);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o644);
    expect(file.read().agent.githubToken).toBe("sensitive-custom-token");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o644);
    file.save(config);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    writeFileSync(path, '[agent]\ngithub_token = "sensitive-custom-token');
    expect(() => file.read()).toThrow(/not valid TOML/);
    expect(file.loadError).not.toContain("sensitive-custom-token");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("round trips reviewer limits and rejects conflicting or fractional values", () => {
  const config = parseConfig("[agent]\nreviewer_soft_limit=0\nreviewer_hard_limit=4");
  expect(settingsView(config, [])).toMatchObject({ reviewerSoftLimit: 0, reviewerHardLimit: 4 });
  const changed = applySettings(config, { reviewerSoftLimit: 2, reviewerHardLimit: 3 });
  expect(parseConfig(renderConfig(changed))).toEqual(changed);
  expect(() => applySettings(config, { reviewerSoftLimit: 5 })).toThrow("Reviewer limits");
  expect(() => parseConfig("[agent]\nreviewer_soft_limit=1.2")).toThrow("Reviewer limits");
});

it("round trips the patch limits and temp location through TOML and Edit config", () => {
  const config = parseConfig("[agent]\nmax_patch_preview_bytes=80000\nmax_patch_preview_lines=500");
  expect(settingsView(config, [])).toMatchObject({
    patchPreviewBytes: 80_000,
    patchPreviewLines: 500,
    maxPatchApiCalls: 100,
    patchTempDirectory: "",
    defaultPatchTempDirectory: tmpdir(),
  });
  const edited = applySettings(config, {
    patchPreviewBytes: 90_000,
    patchTempDirectory: tmpdir(),
    maxPatchApiCalls: 25,
  });
  expect(parseConfig(renderConfig(edited))).toEqual(edited);
  expect(() => applySettings(config, { patchPreviewLines: 0 })).toThrow("patch preview limits");
  expect(() => applySettings(config, { maxPatchApiCalls: 0 })).toThrow("max patch API calls");
  expect(() => applySettings(config, { patchTempDirectory: "relative" })).toThrow(
    "absolute patch temp directory",
  );
});

it("distinguishes zero agent tool calls from an empty limit", () => {
  const config = parseConfig("[agent]\nmax_tool_calls=0");
  expect(settingsView(config, []).maxToolCalls).toBe(0);
  expect(parseConfig(renderConfig(config)).agent.maxToolCalls).toBe(0);
  expect(applySettings(config, { maxToolCalls: 3 }).agent.maxToolCalls).toBe(3);
  expect(applySettings(config, { maxToolCalls: null }).agent.maxToolCalls).toBeNull();
  expect(applySettings(config, { maxToolCalls: "" }).agent.maxToolCalls).toBeNull();
  expect(parseConfig('[agent]\nmax_tool_calls=""').agent.maxToolCalls).toBeNull();
  expect(() => applySettings(config, { maxToolCalls: -1 })).toThrow("Max tool calls");
});

it("lays a second file over the config, without touching it", () => {
  const reviewer = (table: string, name: string) =>
    `[[${table}]]\nname = "${name}"\ntrigger = "always"\ninstruction = "x"\n`;
  const base = parseConfig(
    'theme = "dark"\n[claude]\npath = "/bin/claude"\n' + reviewer("review_agents", "A"),
  );
  const file = join(mkdtempSync(join(tmpdir(), "rb-over-")), "over.toml");
  writeFileSync(
    file,
    'agent_platform = "x"\ntheme = "neon"\n[claude]\nmodel = "opus"\n' +
      reviewer('repos."o/r".review_agents', "B"),
    {
      mode: 0o644,
    },
  );
  const mode = statSync(file).mode;
  const config = new ConfigFile(file).read(base);
  expect(config.reviewAgents.map(({ name }) => name)).toEqual(["A", "B"]);
  expect({ ...config, reviewAgents: base.reviewAgents }).toEqual({
    ...base,
    claude: { ...base.claude, model: "opus" },
  });
  expect(statSync(file).mode).toBe(mode);
  expect(() => new ConfigFile(file + ".none").read(base)).toThrow("no config file");
});
