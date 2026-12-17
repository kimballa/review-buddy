// Add-PR input parsing: bare numbers use the default repo, URLs and owner/repo#N carry their own
// repo, repositories are lowercased, and malformed input or a missing default repo yields an error. Also covers the GitHub URL guard.

import { describe, expect, it } from "vitest";
import { isGithubHttpsUrl, parsePrInput } from "../src/shared/prInput";

describe("parsePrInput", () => {
  it("resolves bare and #-prefixed numbers against the default repo", () => {
    expect(parsePrInput(" 1412 ", "kimballa/review-buddy")).toEqual({
      ok: true,
      ref: { repo: "kimballa/review-buddy", number: 1412 },
    });
    expect(parsePrInput("#7", "a/b")).toEqual({ ok: true, ref: { repo: "a/b", number: 7 } });
  });

  it("requires a default repo for bare numbers", () => {
    expect(parsePrInput("12", "")).toMatchObject({ ok: false });
  });

  it("parses GitHub pull URLs, ignoring trailing paths and queries", () => {
    expect(parsePrInput("https://github.com/octo/hello.js/pull/99/files?w=1", "x/y")).toEqual({
      ok: true,
      ref: { repo: "octo/hello.js", number: 99 },
    });
  });

  it("lowercases the repository so keys are case-insensitive", () => {
    expect(parsePrInput("https://github.com/Kimballa/Review-Buddy/pull/3", "")).toEqual({
      ok: true,
      ref: { repo: "kimballa/review-buddy", number: 3 },
    });
    expect(parsePrInput("3", "Kimballa/Review-Buddy")).toEqual({
      ok: true,
      ref: { repo: "kimballa/review-buddy", number: 3 },
    });
  });

  it("parses owner/repo#number shorthand", () => {
    expect(parsePrInput("octo/repo#5", "")).toEqual({ ok: true, ref: { repo: "octo/repo", number: 5 } });
  });

  it("rejects non-PR input", () => {
    expect(parsePrInput("https://github.com/octo/repo/issues/5", "a/b")).toMatchObject({ ok: false });
    expect(parsePrInput("", "a/b")).toMatchObject({ ok: false });
    expect(parsePrInput("0", "a/b")).toMatchObject({ ok: false });
  });
});

describe("isGithubHttpsUrl", () => {
  it("allows only https github.com URLs", () => {
    expect(isGithubHttpsUrl("https://github.com/a/b/pull/1")).toBe(true);
    expect(isGithubHttpsUrl("http://github.com/a/b/pull/1")).toBe(false);
    expect(isGithubHttpsUrl("https://github.com.evil.test/a")).toBe(false);
    expect(isGithubHttpsUrl("file:///etc/passwd")).toBe(false);
  });
});
