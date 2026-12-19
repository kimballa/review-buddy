// Parses add-PR dialog input into a repository-qualified PR or stack reference.

import type { PrRef } from "./types";

/** Outcome of parsing add-PR input. */
export type PrInputResult = { ok: true; ref: PrRef; stack?: true } | { ok: false; error: string };

export const REPO_PATTERN: RegExp = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const URL_PATTERN: RegExp =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(pull|stack)\/(\d+)(?:[/?#].*)?$/;

/**
 * Parses add-PR input into a PR or stack reference.
 *
 * @param input Raw text: `123`, `#123`, `owner/repo#123`, or a github.com pull or stack URL (extra path
 *   segments such as `/files` and query strings are ignored). Surrounding whitespace is ignored.
 * @param defaultRepo `owner/name` used for bare numbers; may be empty, in which case bare numbers fail.
 * @returns The parsed reference with the repository lowercased, or a user-facing error message.
 */
export function parsePrInput(input: string, defaultRepo: string): PrInputResult {
  const text: string = input.trim();
  if (text === "") {
    return { ok: false, error: "Enter a PR number or a GitHub PR or stack URL." };
  }
  const numberMatch: RegExpMatchArray | null = text.match(/^#?(\d+)$/);
  if (numberMatch) {
    if (!REPO_PATTERN.test(defaultRepo)) {
      return {
        ok: false,
        error: "No default_repo is configured; paste a full GitHub URL or set default_repo.",
      };
    }
    return toResult(defaultRepo, numberMatch[1]);
  }
  const shortMatch: RegExpMatchArray | null = text.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/);
  if (shortMatch) {
    return toResult(shortMatch[1], shortMatch[2]);
  }
  const urlMatch: RegExpMatchArray | null = text.match(URL_PATTERN);
  if (urlMatch) {
    const result: PrInputResult = toResult(`${urlMatch[1]}/${urlMatch[2]}`, urlMatch[4]);
    return result.ok && urlMatch[3] === "stack" ? { ...result, stack: true } : result;
  }
  return { ok: false, error: `Not a PR number or GitHub PR or stack URL: ${text}` };
}

function toResult(repo: string, digits: string): PrInputResult {
  if (repo.split("/").some((part: string) => part === "." || part === "..")) {
    return { ok: false, error: "Enter a valid GitHub repository." };
  }
  const number: number = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(number) || number <= 0) {
    return { ok: false, error: "PR numbers must be positive integers." };
  }
  // GitHub owner and repo names are case-insensitive; lowercase them so keys are canonical.
  return { ok: true, ref: { repo: repo.toLowerCase(), number } };
}

/**
 * Builds the queue key for a PR reference.
 *
 * @param ref Parsed reference.
 * @returns Key in `owner/name#number` form.
 */
export function prKey(ref: PrRef): string {
  return `${ref.repo}#${ref.number}`;
}

/**
 * Reports whether a URL is safe to hand to the OS browser.
 *
 * @param url Candidate URL from the renderer or agent output.
 * @returns True only for https URLs on github.com.
 */
export function isGithubHttpsUrl(url: string): boolean {
  try {
    const parsed: URL = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com";
  } catch {
    return false;
  }
}
