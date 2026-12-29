import { expect, it } from "vitest";
import { fenceLanguage, languageForPath } from "../src/shared/languages";

it.each([
  ["src/app.py", "python"],
  ["src/index.d.ts", "typescript"],
  ["a.mjs", "javascript"],
  ["a.cjs", "javascript"],
  ["App.tsx", "tsx"],
  ["include/a.h", "cpp"],
  ["a.HXX", "cpp"],
  ["main.rs", "rust"],
  ["build/Makefile", "make"],
  ["Dockerfile.dev", "docker"],
  ["CMakeLists.txt", "cmake"],
  ["src.py/LICENSE", undefined],
  ["notes.txt", undefined],
])("finds the language of %s", (path, language) => {
  expect(languageForPath(path)).toBe(language);
});

it("resolves fence aliases and passes other names through", () => {
  expect(["ts", "shell", "shellscript", "python", "mystery"].map(fenceLanguage)).toEqual([
    "typescript",
    "bash",
    "bash",
    "python",
    "mystery",
  ]);
});
