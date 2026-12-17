// Resolves whether the UI runs without animation from the config override and the OS setting.

/**
 * Decides whether to reduce motion.
 *
 * @param configured `prefers_reduced_motion` from config.toml: true always reduces motion, false
 *   always allows it (even when the OS asks to reduce), and undefined defers to the OS.
 * @param osPrefersReduced Whether the OS reports `prefers-reduced-motion: reduce`.
 * @returns True when animations and transitions should be turned off.
 */
export function resolveReducedMotion(configured: boolean | undefined, osPrefersReduced: boolean): boolean {
  return configured ?? osPrefersReduced;
}
