// Theme mode resolution: explicit light/dark win; system follows the OS; invalid stored values fall back to system.

import { describe, expect, it } from "vitest";
import { resolveTheme, toThemePreference } from "../src/shared/theme";

describe("resolveTheme", () => {
  it("follows the OS only for the system preference", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("normalizes unknown preferences to system", () => {
    expect(toThemePreference("neon")).toBe("system");
    expect(toThemePreference("dark")).toBe("dark");
  });
});
