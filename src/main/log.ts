// Terminal activity log for the main process: short timestamped lines, info on stdout and
// warnings/errors on stderr, with long values truncated and secrets redacted.

/** Area of the app a log line is about. */
export type LogTag = "app" | "config" | "gh" | "poll" | "agent" | "window";

/** Longest message, in characters, written on one line. */
const MAX_LINE_CHARS: number = 240;

/** Token shapes GitHub and OpenAI issue; redacted even when they were never registered. */
const TOKEN_PATTERN: RegExp =
  /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g;

/** Configured secret values (such as `[agent] github_token`) that must never appear in the log. */
const secrets: Set<string> = new Set();

/**
 * Registers a secret so it is replaced with `***` wherever it would be logged.
 *
 * @param value Secret value; empty strings are ignored.
 */
export function addLogSecret(value: string): void {
  if (value.trim() !== "") secrets.add(value);
}

/**
 * Prepares text for the log: secrets and token-shaped strings become `***`, whitespace runs
 * (including newlines) collapse to one space, and the result is truncated.
 *
 * @param text Raw text, such as an error message.
 * @param max Longest result in characters; longer text ends with `…`.
 * @param secretValues Secret values to redact; defaults to those registered with `addLogSecret`.
 * @returns One line of safe, bounded text.
 */
export function clean(
  text: string,
  max: number = MAX_LINE_CHARS,
  secretValues: Iterable<string> = secrets,
): string {
  let safe: string = text;
  for (const secret of secretValues) safe = safe.split(secret).join("***");
  safe = safe.replace(TOKEN_PATTERN, "***").replace(/\s+/g, " ").trim();
  return safe.length <= max ? safe : `${safe.slice(0, max - 1)}…`;
}

/**
 * Formats one log line.
 *
 * @param tag Area of the app.
 * @param message Human-readable description; cleaned before formatting.
 * @param now Time of the event, shown as local HH:MM:SS.
 * @returns The line, e.g. `14:02:07 [agent] o/r#7 first look started`.
 */
export function formatLogLine(tag: LogTag, message: string, now: Date = new Date()): string {
  const time: string = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part: number) => String(part).padStart(2, "0"))
    .join(":");
  return `${time} [${tag}] ${clean(message)}`;
}

/**
 * Describes an unknown thrown value in one line.
 *
 * @param error Caught value.
 * @returns Its message (or string form), cleaned.
 */
export function errorText(error: unknown): string {
  return clean(error instanceof Error ? error.message : String(error));
}

/** Writes activity lines; use instead of bare `console` calls in the main process. */
export const log = {
  /** Something the app did (stdout). */
  info(tag: LogTag, message: string): void {
    console.log(formatLogLine(tag, message));
  },
  /** Something went wrong but the app carries on (stderr). */
  warn(tag: LogTag, message: string): void {
    console.warn(formatLogLine(tag, message));
  },
  /** A failure, with the error's message appended (stderr). */
  error(tag: LogTag, message: string, error?: unknown): void {
    console.error(formatLogLine(tag, error === undefined ? message : `${message}: ${errorText(error)}`));
  },
};

/**
 * Formats a duration for the log.
 *
 * @param startMs `performance.now()` (or `Date.now()`) value when the work started.
 * @param endMs Matching value when it ended; defaults to now on the same clock as `Date.now()`.
 * @returns For example `840ms` or `12.3s`.
 */
export function elapsed(startMs: number, endMs: number = Date.now()): string {
  const ms: number = Math.max(0, Math.round(endMs - startMs));
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}
