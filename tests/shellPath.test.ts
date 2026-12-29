// Login-shell PATH loading: the PATH is read from between markers despite rc-file noise, merged
// ahead of the current PATH without duplicates, and any shell failure (error or timeout) yields no
// PATH rather than an exception.

import { describe, expect, it } from "vitest";
import { loginShellEnv, mergePaths, parseShellEnv } from "../src/core/shellPath";

describe("parseShellEnv", () => {
  it("extracts the values between markers and ignores rc-file output", () => {
    expect(
      parseShellEnv(
        "Welcome!\n__REVIEWBUDDY_PATH__/opt/homebrew/bin:/usr/bin__REVIEWBUDDY_PATH____REVIEWBUDDY_PATH__code -w__REVIEWBUDDY_PATH__bye",
      ),
    ).toEqual({ path: "/opt/homebrew/bin:/usr/bin", visual: "", editor: "code -w" });
    expect(parseShellEnv("no markers here")).toBeUndefined();
    expect(
      parseShellEnv("__REVIEWBUDDY_PATH____REVIEWBUDDY_PATH____REVIEWBUDDY_PATH____REVIEWBUDDY_PATH__"),
    ).toBeUndefined();
  });
});

describe("mergePaths", () => {
  it("puts the shell PATH first and drops duplicates and empty entries", () => {
    expect(mergePaths("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin::/sbin")).toBe(
      "/opt/homebrew/bin:/usr/bin:/bin:/sbin",
    );
  });
});

describe("loginShellEnv", () => {
  it("runs an interactive login shell and parses its PATH", async () => {
    const seen: string[][] = [];
    const env = await loginShellEnv("/bin/zsh", async (file, args) => {
      seen.push([file, ...args]);
      return "__REVIEWBUDDY_PATH__/a:/b__REVIEWBUDDY_PATH____REVIEWBUDDY_PATH____REVIEWBUDDY_PATH__";
    });
    expect(env?.path).toBe("/a:/b");
    expect(seen[0].slice(0, 2)).toEqual(["/bin/zsh", "-ilc"]);
  });

  it("returns undefined when the shell fails or times out", async () => {
    expect(await loginShellEnv("/bin/zsh", () => Promise.reject(new Error("timed out")))).toBeUndefined();
  });
});
