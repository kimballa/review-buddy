// Reduced-motion resolution: an explicit config value wins over the OS in both directions, and an
// unset value follows the OS (allowing animation when the OS does not ask to reduce motion).

import { describe, expect, it } from "vitest";
import { resolveReducedMotion } from "../src/shared/motion";

describe("resolveReducedMotion", () => {
  it("lets the config override the OS either way", () => {
    expect(resolveReducedMotion(true, false)).toBe(true);
    expect(resolveReducedMotion(false, true)).toBe(false);
  });

  it("follows the OS when the config is unset", () => {
    expect(resolveReducedMotion(undefined, true)).toBe(true);
    expect(resolveReducedMotion(undefined, false)).toBe(false);
  });
});
