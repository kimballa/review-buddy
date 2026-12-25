// Expands the short PR names the CLI accepts ("quasikeys") into full `owner/repo#123` keys.

import { parsePrInput, prKey } from "./prInput";

/** What a quasikey can leave out; each is looked up only when the quasikey needs it. */
export interface QuasiKeyDefaults {
  /** The user's GitHub username, used as the owner of `repo#123`. */
  login: () => Promise<string>;
  /** Configured `default_repo`, used for a bare number; empty when unset. */
  defaultRepo: () => string;
}

/**
 * Resolves a quasikey.
 *
 * @param input `owner/repo#123`, `repo#123`, `123`, `#123`, or a GitHub pull request URL.
 * @param defaults Sources for the parts the input leaves out.
 * @returns The PR key with the repository lowercased.
 * @throws Error with a user-facing message when the input cannot be resolved.
 */
export async function resolveQuasiKey(input: string, defaults: QuasiKeyDefaults): Promise<string> {
  let text: string = input.trim();
  let defaultRepo: string = "";
  if (/^#?\d+$/.test(text)) {
    defaultRepo = defaults.defaultRepo().trim();
    if (!defaultRepo)
      throw new Error(
        `"${text}" needs a default repository, but default_repo is not configured. ` +
          "Set default_repo in ReviewBuddy's config, or use owner/repo#123.",
      );
  } else if (/^[A-Za-z0-9_.-]+#\d+$/.test(text)) {
    text = `${await defaults.login()}/${text}`;
  }
  const parsed = parsePrInput(text, defaultRepo);
  if (!parsed.ok || parsed.stack)
    throw new Error(`Not a pull request: ${input}. Use owner/repo#123, repo#123, or 123.`);
  return prKey(parsed.ref);
}
