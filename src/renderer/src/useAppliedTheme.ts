// React hook that applies the resolved light/dark theme to the document and tracks OS changes.

import { useEffect, useState } from "react";
import { resolveTheme } from "../../shared/theme";
import type { ResolvedTheme, ThemePreference } from "../../shared/types";

const DARK_QUERY: string = "(prefers-color-scheme: dark)";

/**
 * Resolves the theme preference, follows OS appearance changes when set to `system`, and writes
 * the result to `<html data-theme>`.
 *
 * @param preference Stored preference.
 * @returns The applied theme.
 */
export function useAppliedTheme(preference: ThemePreference): ResolvedTheme {
  const [systemDark, setSystemDark] = useState<boolean>(() => window.matchMedia(DARK_QUERY).matches);
  useEffect(() => {
    const query: MediaQueryList = window.matchMedia(DARK_QUERY);
    const listener = (event: MediaQueryListEvent): void => setSystemDark(event.matches);
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, []);
  const theme: ResolvedTheme = resolveTheme(preference, systemDark);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return theme;
}
