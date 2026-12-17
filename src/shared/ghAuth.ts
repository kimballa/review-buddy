// Classifies `gh` CLI failures as authentication or missing-binary problems for the GitHub auth banner.

/** Why `gh` cannot be used: it is not signed in, or the binary cannot be found or run. */
export type GhAuthProblem = "unauthenticated" | "missing";

/** Result of checking `gh auth status`. */
export interface GhAuthStatus {
  /** The problem found, or `none` when `gh` is installed and signed in. */
  problem: GhAuthProblem | "none";
  /** Short excerpt of the `gh` output explaining the problem; empty when there is none. */
  detail: string;
}

/** GitHub auth state shown to the renderer. */
export interface GhAuthView extends GhAuthStatus {
  /**
   * Increments each time a new failure episode should show the banner again: when a problem first
   * appears and when a later user action fails while it persists. The renderer hides the banner
   * only for the episode the user dismissed.
   */
  episode: number;
}

// The binary is absent or not executable (spawn errors, or a bad `[tools] gh_path`).
const MISSING_PATTERNS: readonly RegExp[] = [/\bENOENT\b/, /\bEACCES\b/, /command not found/i, /\bgh_path\b/];

// Output from `gh` when it has no usable credentials, or GitHub rejected them.
const AUTH_PATTERNS: readonly RegExp[] = [
  /gh auth login/i,
  /not logged in/i,
  /authentication (token|required)/i,
  /requires authentication/i,
  /bad credentials/i,
  /\bHTTP 401\b/i,
  /\b401 Unauthorized\b/i,
  /token .*\b(is invalid|expired|revoked)\b/i,
  /re-?authenticate/i,
];

/** Longest `detail` excerpt kept from `gh` output. */
const MAX_DETAIL_CHARS: number = 240;

/**
 * Classifies a failed `gh` invocation from its error text (stderr or the spawn error message).
 *
 * @param message Error text from the failed call.
 * @returns `missing` when the binary could not be run, `unauthenticated` when `gh` reports missing
 *   or rejected credentials, or undefined for other failures (network, not found, rate limits).
 */
export function classifyGhError(message: string): GhAuthProblem | undefined {
  if (MISSING_PATTERNS.some((pattern) => pattern.test(message))) return "missing";
  if (AUTH_PATTERNS.some((pattern) => pattern.test(message))) return "unauthenticated";
  return undefined;
}

/**
 * Condenses `gh` error output into a one-line excerpt for display.
 *
 * @param message Error text from `gh`.
 * @returns Non-empty lines joined with spaces, truncated to a short length.
 */
export function ghErrorDetail(message: string): string {
  const oneLine: string = message
    .split("\n")
    .map((line: string) => line.trim())
    .filter((line: string) => line !== "")
    .join(" ");
  return oneLine.length <= MAX_DETAIL_CHARS ? oneLine : `${oneLine.slice(0, MAX_DETAIL_CHARS)}…`;
}
