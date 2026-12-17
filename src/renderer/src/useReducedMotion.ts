// React hook that resolves reduced motion from the config and the OS and marks it on <html>.

import { useEffect, useState } from "react";
import { resolveReducedMotion } from "../../shared/motion";

const REDUCE_QUERY: string = "(prefers-reduced-motion: reduce)";

/**
 * Follows the OS reduced-motion setting, applies the config override, and writes the result to
 * `<html data-reduced-motion>`, which app.css uses to turn off every animation and transition.
 *
 * @param configured `prefers_reduced_motion` from the config, or null to follow the OS.
 * @returns True when motion is reduced.
 */
export function useReducedMotion(configured: boolean | null): boolean {
  const [osReduced, setOsReduced] = useState<boolean>(() => window.matchMedia(REDUCE_QUERY).matches);
  useEffect(() => {
    const query: MediaQueryList = window.matchMedia(REDUCE_QUERY);
    const listener = (event: MediaQueryListEvent): void => setOsReduced(event.matches);
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, []);
  const reduced: boolean = resolveReducedMotion(configured ?? undefined, osReduced);
  useEffect(() => {
    document.documentElement.dataset.reducedMotion = String(reduced);
  }, [reduced]);
  return reduced;
}
