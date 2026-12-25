import { describe, expect, it, vi } from "vitest";
import { resolveQuasiKey } from "../src/shared/quasiKey";

const defaults = (defaultRepo = "Acme/Widgets") => ({
  login: vi.fn(async () => "Octo"),
  defaultRepo: vi.fn(() => defaultRepo),
});

describe("resolveQuasiKey", () => {
  it.each([
    ["Owner/Repo#12", "owner/repo#12"],
    ["Tool#3", "octo/tool#3"],
    ["123", "acme/widgets#123"],
    ["#123", "acme/widgets#123"],
    ["https://github.com/o/r/pull/5/files", "o/r#5"],
  ])("expands %s", async (input, key) => {
    expect(await resolveQuasiKey(input, defaults())).toBe(key);
  });

  it("looks up only what the input leaves out", async () => {
    const lookups = defaults();
    await resolveQuasiKey("o/r#1", lookups);
    expect(lookups.login).not.toHaveBeenCalled();
    expect(lookups.defaultRepo).not.toHaveBeenCalled();
  });

  it("rejects a bare number without a default repository", async () => {
    await expect(resolveQuasiKey("7", defaults(""))).rejects.toThrow("default_repo is not configured");
  });

  it.each(["", "widgets", "o/r", "o/r#0", "a/b/c#1", "https://github.com/o/r/stack/5"])(
    "rejects %j",
    async (input) => {
      await expect(resolveQuasiKey(input, defaults())).rejects.toThrow("Not a pull request");
    },
  );
});
