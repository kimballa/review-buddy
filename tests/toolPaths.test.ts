// Codex CLI resolution: a configured `[codex] path` wins (and an unusable one is an error
// naming the key), otherwise `codex` is found on PATH, otherwise the SDK's own default is used.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isCodexInstalled, resolveClaudePath, resolveCodexPath } from "../src/core/toolPaths";

let dir: string;

function executable(path: string): string {
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-tools-"));
  mkdirSync(join(dir, "bin"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("does not count the Codex CLI that package scripts put on PATH as installed", () => {
  const scripts = join(dir, "node_modules", ".bin");
  mkdirSync(scripts, { recursive: true });
  const bundled = executable(join(scripts, "codex"));
  const pathEnv = [join(dir, "bin"), scripts].join(delimiter);
  expect(isCodexInstalled("", pathEnv)).toBe(false);
  expect(isCodexInstalled(bundled, pathEnv)).toBe(true);
  executable(join(dir, "bin", "codex"));
  expect(isCodexInstalled("", pathEnv)).toBe(true);
});

describe("resolveCodexPath", () => {
  it("prefers the configured path over PATH", () => {
    const configured: string = executable(join(dir, "my-codex"));
    executable(join(dir, "bin", "codex"));
    expect(resolveCodexPath(configured, join(dir, "bin"), dir)).toEqual({
      ok: true,
      path: configured,
      source: "config",
    });
  });

  it("reports an unusable configured path instead of falling back", () => {
    executable(join(dir, "bin", "codex"));
    const result = resolveCodexPath("~/missing/codex", join(dir, "bin"), dir);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("[codex] path");
  });

  it("finds codex on PATH when not configured", () => {
    const onPath: string = executable(join(dir, "bin", "codex"));
    expect(resolveCodexPath("", `/nonexistent:${join(dir, "bin")}`, dir)).toEqual({
      ok: true,
      path: onPath,
      source: "path",
    });
  });

  it.skipIf(process.platform === "win32")("uses the npm launcher when codex is absent from PATH", () => {
    expect(resolveCodexPath("", join(dir, "bin"), dir)).toEqual({
      ok: true,
      path: expect.stringContaining("/@openai/codex/bin/codex.js"),
      source: "bundled",
    });
  });
});

describe("resolveClaudePath", () => {
  it("uses the configured path, then PATH, and has no bundled copy to fall back on", () => {
    const configured = executable(join(dir, "my-claude"));
    const onPath = executable(join(dir, "bin", "claude"));
    expect(resolveClaudePath(configured, join(dir, "bin"), dir)).toMatchObject({
      ok: true,
      path: configured,
    });
    expect(resolveClaudePath("", join(dir, "bin"), dir)).toMatchObject({ ok: true, path: onPath });
    const unusable = resolveClaudePath("~/missing/claude", join(dir, "bin"), dir);
    expect(!unusable.ok && unusable.error).toContain("[claude] path");
    expect(resolveClaudePath("", "/nonexistent", dir).ok).toBe(false);
  });
});
