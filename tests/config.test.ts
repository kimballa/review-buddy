// Config and paths: XDG roots resolve with the ReviewBuddy folder (ignoring relative overrides),
// TOML parsing applies defaults and validation, rendered config (including saved window bounds)
// round-trips (including [tools] paths and the reduced-motion override, whose absence or empty
// value means "follow the OS"), and saving re-reads the file (keeping hand edits) but refuses to overwrite a file
// that is not valid TOML.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigFile, applyConfigChange, defaultConfig, parseConfig, renderConfig } from "../src/main/config";
import type { AppConfig } from "../src/main/config";
import { resolveAppPaths } from "../src/main/paths";

describe("resolveAppPaths", () => {
  it("uses ~/.config and ~/.local/share by default", () => {
    expect(resolveAppPaths({}, "/home/u")).toEqual({
      configDir: "/home/u/.config/ReviewBuddy",
      configFile: "/home/u/.config/ReviewBuddy/config.toml",
      dataDir: "/home/u/.local/share/ReviewBuddy",
      databaseFile: "/home/u/.local/share/ReviewBuddy/state.sqlite",
    });
  });

  it("honors absolute XDG overrides and ignores relative ones", () => {
    const paths = resolveAppPaths({ XDG_CONFIG_HOME: "/cfg", XDG_DATA_HOME: "relative/data" }, "/home/u");
    expect(paths.configFile).toBe("/cfg/ReviewBuddy/config.toml");
    expect(paths.dataDir).toBe("/home/u/.local/share/ReviewBuddy");
  });
});

describe("config TOML", () => {
  it("applies defaults and validates values", () => {
    const config: AppConfig = parseConfig(
      'theme = "neon"\npoll_interval_seconds = 3\npersonal_code_paths = ["a/", 4]\n[agent]\nkind = "fake"\n',
    );
    expect(config.theme).toBe("system");
    expect(config.cursor).toBe("bar");
    expect(config.showDone).toBe(true);
    expect(parseConfig('cursor = "invalid"').cursor).toBe("bar");
    expect(config.pollIntervalSeconds).toBe(15);
    expect(config.personalCodePaths).toEqual(["a/"]);
    expect(config.agent.kind).toBe("fake");
    expect(config.agent.sandboxMode).toBe("read-only");
    expect(config.agent.networkAccess).toBe(false);
    expect(config.prefersReducedMotion).toBeUndefined();
    expect(parseConfig('prefers_reduced_motion = ""\n').prefersReducedMotion).toBeUndefined();
    expect(parseConfig("prefers_reduced_motion = false\n").prefersReducedMotion).toBe(false);
  });

  it("prefers top-level model settings and preserves legacy defaults on save", () => {
    const legacy = '[agent]\nmodel = "old"\nreasoning_effort = "low"\n';
    expect(parseConfig(legacy).agent).toMatchObject({ model: "old", reasoningEffort: "low" });
    const config = parseConfig('model = "main"\nreasoning = "medium"\n' + legacy);
    expect(config.agent).toMatchObject({ model: "main", reasoningEffort: "medium" });
    const rendered = renderConfig(config);
    expect(rendered.split("[window]")[0]).toContain('model = "main"');
    expect(rendered.split("[window]")[0]).toContain('reasoning = "medium"');
    expect(parseConfig(rendered)).toEqual(config);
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
        tools: { ghPath: "/opt/homebrew/bin/gh", codexPath: "~/bin/codex" },
      },
      "personal_code_paths",
      ["src/backend/", 'quote"d'],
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
        renderConfig({ ...defaultConfig(), defaultRepo: "o/r", personalCodePaths: ["a/"] }),
      );
      const next: AppConfig = file.update((fresh) => ({ ...fresh, theme: "dark" }));
      expect(next).toMatchObject({ defaultRepo: "o/r", personalCodePaths: ["a/"], theme: "dark" });
      expect(parseConfig(readFileSync(path, "utf8"))).toEqual(next);
    });
  });

  it("refuses to overwrite an invalid file and reports why", () => {
    withFile((path: string) => {
      writeFileSync(path, 'default_repo = "o/r"\npersonal_code_paths = [\n');
      const file: ConfigFile = new ConfigFile(path);
      expect(file.load()).toEqual(defaultConfig());
      expect(file.loadError).toContain("not valid TOML");
      expect(() => file.update((fresh) => ({ ...fresh, theme: "dark" }))).toThrow(/not valid TOML/);
      expect(readFileSync(path, "utf8")).toBe('default_repo = "o/r"\npersonal_code_paths = [\n');
    });
  });
});
