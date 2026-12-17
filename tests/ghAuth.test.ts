// gh failure classification for the GitHub auth banner: missing-binary and signed-out output from
// gh (API calls and `gh auth status`) is recognized, while ordinary failures such as a missing PR
// or a network error are not; error detail is condensed to one short line.

import { describe, expect, it } from "vitest";
import { classifyGhError, ghErrorDetail } from "../src/shared/ghAuth";

describe("classifyGhError", () => {
  it("recognizes a gh binary that cannot run", () => {
    expect(classifyGhError("gh api failed: spawn gh ENOENT")).toBe("missing");
    expect(classifyGhError('[tools] gh_path = "/nope/gh" in config.toml is not an executable file.')).toBe(
      "missing",
    );
  });

  it("recognizes signed-out and rejected-credential output", () => {
    for (const message of [
      "gh api failed: To get started with GitHub CLI, please run:  gh auth login",
      "gh auth failed: You are not logged into any GitHub hosts. To log in, run: gh auth login",
      "gh api failed: HTTP 401: Bad credentials (https://api.github.com/graphql)",
      "X Failed to log in to github.com account mira (keyring)\n  - The token in keyring is invalid.",
    ]) {
      expect(classifyGhError(message)).toBe("unauthenticated");
    }
  });

  it("ignores failures unrelated to authentication", () => {
    expect(
      classifyGhError("gh api failed: GraphQL: Could not resolve to a PullRequest (repository.pullRequest)"),
    ).toBe(undefined);
    expect(classifyGhError("gh api failed: error connecting to api.github.com")).toBe(undefined);
    expect(classifyGhError("gh api failed: HTTP 403: API rate limit exceeded")).toBe(undefined);
  });
});

describe("ghErrorDetail", () => {
  it("joins lines and truncates long output", () => {
    expect(ghErrorDetail("  first\n\n  second  \n")).toBe("first second");
    expect(ghErrorDetail("x".repeat(500))).toHaveLength(241);
  });
});
