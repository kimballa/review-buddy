// Resolves the system/light/dark theme preference into the concrete theme to render.

import type { CursorPreference, ResolvedTheme, ThemePreference } from "./types";

/**
 * Resolves a theme preference.
 *
 * @param preference Stored preference; `system` defers to the OS setting.
 * @param systemPrefersDark Whether the OS currently prefers a dark appearance.
 * @returns The theme to apply.
 */
export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  return preference;
}

/**
 * Normalizes an untrusted value (from TOML or IPC) into a theme preference.
 *
 * @param value Candidate value.
 * @returns The value when valid, otherwise `system`.
 */
export function toThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

/** Checks whether a TOML or IPC value is a supported composer cursor shape. */
export function isCursorPreference(value: unknown): value is CursorPreference {
  return value === "bar" || value === "block" || value === "underscore";
}
