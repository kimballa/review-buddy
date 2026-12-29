import { expect, it } from "vitest";
import { editorCommand } from "../src/core/editor";

const vscode = "/Applications/Visual Studio Code.app";
const code = `${vscode}/Contents/Resources/app/bin/code`;

it.each([
  [{ VISUAL: "code --wait", EDITOR: "subl" }, vscode, 7, ["code", "--wait", "-g", "/a.py:7"]],
  [{ VISUAL: "", EDITOR: "subl" }, vscode, 7, ["subl", "/a.py:7"]],
  [{ EDITOR: "bbedit" }, vscode, 7, ["bbedit", "/a.py"]],
  [{ EDITOR: "/usr/bin/vim" }, vscode, 7, [code, "-g", "/a.py:7"]],
  [{}, vscode, undefined, [code, "/a.py"]],
  [{}, "", 7, ["open", "-t", "/a.py"]],
])("chooses an editor for %o", (env, app, line, expected) => {
  expect(editorCommand(env as unknown as NodeJS.ProcessEnv, app, "darwin", "/a.py", line)).toEqual(expected);
});
