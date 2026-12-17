// Composer keys: plain Enter submits, modified Enter inserts a newline, and IME composition or other
// keys fall through to default handling.

import { describe, expect, it } from "vitest";
import { composerKeyAction } from "../src/shared/composerKeys";
import type { ComposerKeyEvent } from "../src/shared/composerKeys";

const enter: ComposerKeyEvent = {
  key: "Enter",
  isComposing: false,
  keyCode: 13,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
};

describe("composerKeyAction", () => {
  it("submits on plain Enter", () => {
    expect(composerKeyAction(enter)).toBe("submit");
  });

  it("inserts a newline on Cmd, Ctrl, or Shift+Enter", () => {
    expect(composerKeyAction({ ...enter, metaKey: true })).toBe("newline");
    expect(composerKeyAction({ ...enter, ctrlKey: true })).toBe("newline");
    expect(composerKeyAction({ ...enter, shiftKey: true })).toBe("newline");
  });

  it("leaves IME composition and other keys alone", () => {
    expect(composerKeyAction({ ...enter, isComposing: true })).toBe("none");
    expect(composerKeyAction({ ...enter, keyCode: 229 })).toBe("none");
    expect(composerKeyAction({ ...enter, key: "a", keyCode: 65 })).toBe("none");
  });
});
