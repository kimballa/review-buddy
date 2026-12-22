import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import issueDecision from "./prompts/issue-decision.md?raw";
import issueResponse from "./prompts/issue-response.md?raw";
import system from "./prompts/system.md?raw";
import type { Issue } from "../shared/types";
import { formatMemories, type Memories } from "./memories";
import type { ReviewThread } from "./github";
import { DEFAULT_PATCH_PREVIEW_BYTES, DEFAULT_PATCH_PREVIEW_LINES } from "../shared/settings";
import { patchPreview } from "./patchFiles";

/** Largest review-threads section, in characters, inlined into a prompt. */
export const MAX_THREADS_CHARS: number = 30_000;

/** PR text the agent cannot otherwise see without network access. */
export interface PrDetails {
  /** PR description (already length-capped by the GitHub client). */
  body: string;
  /** The reviewer's review threads with comment text. */
  threads: ReviewThread[];
}

/** Inputs for a follow-up prompt. */
export interface FollowUpInput {
  /** Last reviewed commit, or a label such as "PR base" when none. */
  fromSha: string;
  /** Current head commit. */
  toSha: string;
  /** Patch to review. */
  patch: string;
  /** When set, explains that `patch` is not an increment (e.g. the base branch moved). */
  patchNote: string;
  /** Short descriptions of non-commit activity (comments, resolutions). */
  activity: string[];
  /** PR description and review threads. */
  details: PrDetails;
}

/** Values substituted into skill templates. */
export interface PromptContext {
  /** Reviewer display name or login. */
  reviewer: string;
  /** PR key, e.g. `owner/repo#12`. */
  prKey: string;
  /** PR URL. */
  prUrl: string;
  /** PR title. */
  title: string;
  /** Reviewer's personal code paths. */
  personalCodePaths: string[];
  /** Local checkout path the agent can inspect, or empty when none is configured. */
  workingDirectory: string;
  /** Whether the agent has network access (and so can run `gh` itself). */
  networkAccess: boolean;
  toolsDisabled?: boolean;
  /** Lasting guidance saved by the reviewer. */
  memories: Memories;
  patchPreview?: { text: string; file?: string };
}

const stock = {
  "on-first-look": "Use the /first-look skill.\n\n[PR_URL]\n\n[PR_DETAILS]\n\n[PATCH]",
  "on-new-patch": "Use the /follow-up skill.\n\n[RANGE]\n\n[ACTIVITY]\n\n[PR_DETAILS]\n\n[PATCH]",
  "on-message": "Use the /directives skill.\n\nThe reviewer asks:\n\n[MESSAGES]",
  "choose-reviewers":
    "Use the /select-reviewers skill. Return the exact names in priority order in the reviewers array. ReviewBuddy applies the configured launch limits.\n\n[REVIEWERS]",
  "specialist-review":
    "Report your findings to ReviewBuddy.\n\n[INSTRUCTION]\n\n[PR_URL]\n\n[PR_DETAILS]\n\n[PATCH]",
  "combine-reviews":
    "Fold the specialist feedback into your first look. Report additional findings, then end with the /bottom-line recommendation for the whole PR.\n\n[FEEDBACK]",
};

export type Operation = keyof typeof stock;

const previousLimitPrompt =
  "Use the /select-reviewers skill. Return the exact names in priority order in the reviewers array. ReviewBuddy starts the first three and asks the user to approve any additional reviewers.\n\n[REVIEWERS]\n";
const previousReviewerPrompt =
  "Choose the specialists needed for this PR based on their triggers. Return their exact names in the reviewers array, possibly empty. ReviewBuddy will run them.\n\n[REVIEWERS]\n";

export function seedPrompts(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const readme = `# Customize ReviewBuddy

You can edit these Markdown prompts. Add guidance alongside the skill calls and placeholders.
ReviewBuddy reads the file at each operation and adds missing files on launch.
Your edits survive restarts and upgrades.
Move a file out of this folder and restart to restore its default.

Keep the bracketed placeholders where you want the PR link, description and review threads,
patch, range, activity, messages, reviewer table, specialist instruction or feedback inserted.
The bundled skills are maintained separately by ReviewBuddy.
`;
  for (const [name, body] of Object.entries({ ...stock, "README-prompts": readme })) {
    const path = join(dir, name + ".md");
    if (!existsSync(path)) writeFileSync(path, body + "\n", { flag: "wx" });
    else if (
      name === "choose-reviewers" &&
      [previousLimitPrompt, previousReviewerPrompt].includes(readFileSync(path, "utf8"))
    ) {
      writeFileSync(path, body + "\n");
    }
  }
}

export function templateFor(operation: Operation, dir?: string): string {
  return dir ? readFileSync(join(dir, operation + ".md"), "utf8") : stock[operation];
}

export function expand(template: string, values: Record<string, string>): string {
  return template.replace(/\[([A-Z][A-Z0-9_]*)\]/g, (token: string, key: string) => values[key] ?? token);
}

/** Review rules, checkout, and memories; every new or replacement thread needs them. */
export function preamble(context: PromptContext): string {
  const paths = context.personalCodePaths.map((path) => "- " + path).join("\n") || "- (none configured)";
  const checkout = context.workingDirectory
    ? "A local checkout is available at " +
      context.workingDirectory +
      "; use it for the reimplementation check."
    : "No local checkout is configured; skip the reimplementation check.";
  return [
    system
      .replace(/^<!--.*-->/, "")
      .trim()
      .replaceAll("{{reviewer}}", context.reviewer)
      .replaceAll("{{prKey}}", context.prKey)
      .replaceAll("{{prUrl}}", context.prUrl),
    "The reviewer's personal code paths for this repository (changes there deserve more attention):\n" +
      paths,
    checkout,
    formatMemories(context.memories),
  ].join("\n\n");
}

function formatPatch(context: PromptContext, patch: string, empty = ""): string {
  const preview =
    context.patchPreview?.text ??
    patchPreview(patch, DEFAULT_PATCH_PREVIEW_BYTES, DEFAULT_PATCH_PREVIEW_LINES);
  const body = "```diff\n" + (patch ? preview : empty) + "\n```";
  if (preview === patch) return body;
  const file = context.patchPreview?.file;
  const advice = file
    ? `Read the rest of the patch from \`${file}\`. This file is readable without approval.`
    : context.toolsDisabled
      ? "Tools are disabled, so only the preview is available. Call out the limited coverage."
      : context.networkAccess
        ? "For the rest, use gh pr diff."
        : "Base your judgment on the portion shown and say that the patch was truncated.";
  return body + "\n\nThe inline patch is a preview. " + advice;
}

/**
 * Formats the reviewer's threads for a prompt: location, state, and each comment's text.
 *
 * @param threads Threads to list.
 * @returns Markdown at most about `MAX_THREADS_CHARS` long, ending with a note when truncated.
 */
export function formatThreads(threads: ReviewThread[]): string {
  if (threads.length === 0) return "(no review threads from the reviewer)";
  const blocks: string[] = threads.map((thread: ReviewThread, index: number) => {
    const location: string = thread.line === null ? thread.path : `${thread.path}:${thread.line}`;
    const state: string = `${thread.isResolved ? "resolved" : "unresolved"}${thread.isOutdated ? ", outdated" : ""}`;
    const comments: string = thread.comments
      .map((comment) => `  - **${comment.author || "unknown"}**: ${comment.body.replace(/\s*\n\s*/g, " ")}`)
      .join("\n");
    return `${index + 1}. \`${location}\` (${state})\n${comments}`;
  });
  let result: string = "";
  for (const [index, block] of blocks.entries()) {
    if (result.length + block.length > MAX_THREADS_CHARS) {
      return `${result}\n... (${blocks.length - index} more threads omitted to bound prompt size)`;
    }
    result += (result ? "\n" : "") + block;
  }
  return result;
}

function detailSections(details: PrDetails): string[] {
  return [
    `## PR description\n\n${details.body.trim() || "(no description)"}`,
    `## Your review threads\n\n${formatThreads(details.threads)}`,
  ];
}

/** Bootstrap a replacement thread without asking for another first look. */
export function wholePrContext(context: PromptContext, details: PrDetails, patch: string): string {
  return [
    context.prKey + ": " + context.title,
    ...detailSections(details),
    "## Patch (whole PR)\n\n" + formatPatch(context, patch),
  ].join("\n\n");
}

export function firstLookPrompt(
  context: PromptContext,
  patch: string,
  details: PrDetails,
  template: string = stock["on-first-look"],
  instruction?: string,
): string {
  return [
    instruction === undefined ? "[skill:first-look]" : "[skill:specialist]",
    preamble(context),
    expand(template, {
      PR_URL: context.prUrl,
      PR_DETAILS:
        "## PR\n\n" + context.prKey + ": " + context.title + "\n\n" + detailSections(details).join("\n\n"),
      PATCH: "## Patch\n\n" + formatPatch(context, patch),
      INSTRUCTION: instruction ?? "",
    }),
  ].join("\n\n");
}

export function followUpPrompt(
  context: PromptContext,
  input: FollowUpInput,
  template: string = stock["on-new-patch"],
): string {
  const activityText: string =
    input.activity.length > 0 ? input.activity.map((line: string) => `- ${line}`).join("\n") : "- (none)";
  const patchHeading: string = input.patchNote ? "Patch (whole PR)" : "Patch since last review";
  const note: string = input.patchNote ? `**Note:** ${input.patchNote}\n\n` : "";

  return [
    "[skill:follow-up]",
    preamble(context),
    expand(template, {
      PR_URL: context.prUrl,
      RANGE:
        "## Range\n\n" +
        input.fromSha.slice(0, 12) +
        ".." +
        input.toSha.slice(0, 12) +
        " on " +
        context.prKey,
      ACTIVITY: "## Other activity\n\n" + activityText,
      PR_DETAILS: detailSections(input.details).join("\n\n"),
      PATCH: "## " + patchHeading + "\n\n" + note + formatPatch(context, input.patch, "(no code changes)"),
    }),
  ].join("\n\n");
}

/** Asks for a verdict on an issue the coding agent responded to. */
export function issueResponsePrompt(
  context: PromptContext,
  issue: Issue,
  message: string,
  reviewedSha: string,
): string {
  const { id, source, code, priority, file, line, endLine, body } = issue;
  const instructions =
    source === "User"
      ? "The reviewer filed this issue, so only they can change or close it. Give your assessment."
      : issueDecision.trim();
  return [
    "[skill:issue-response]",
    preamble(context),
    expand(issueResponse, {
      REVIEWED_SHA: reviewedSha || "(none)",
      INSTRUCTIONS: instructions,
      RECORD: JSON.stringify({
        issue: { id, source, code, priority, file, line, endLine, body },
        codingAgentMessage: message,
      }),
    }).trim(),
  ].join("\n\n");
}

export function chatPrompt(messages: string[], context: PromptContext, template: string): string {
  return [
    "[skill:chat]",
    preamble(context),
    expand(template, { PR_URL: context.prUrl, MESSAGES: messages.join("\n\n") }),
  ].join("\n\n");
}
