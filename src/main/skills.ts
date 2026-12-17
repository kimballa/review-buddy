// Composes agent prompts from the bundled skill markdown files and PR context.

import directives from "./skills/directives.md?raw";
import feedbackAddressed from "./skills/feedback-addressed.md?raw";
import firstLook from "./skills/first-look.md?raw";
import followUp from "./skills/follow-up.md?raw";
import incrementReport from "./skills/increment-report.md?raw";
import preScreen from "./skills/pre-screen.md?raw";
import quickVsDeep from "./skills/quick-vs-deep.md?raw";
import system from "./skills/system.md?raw";
import triageDepth from "./skills/triage-depth.md?raw";
import type { ReviewThread } from "./github";

/** Largest patch, in characters, inlined into a prompt. */
export const MAX_PATCH_CHARS: number = 120_000;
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
  /** Local checkout path the agent runs in, or empty when none is configured. */
  workingDirectory: string;
  /** Whether the agent has network access (and so can run `gh` itself). */
  networkAccess: boolean;
}

function strip(markdown: string): string {
  return markdown.replace(/^(<!--.*-->\s*\n)+/, "").trim();
}

function fill(template: string, context: PromptContext): string {
  const paths: string =
    context.personalCodePaths.length > 0
      ? context.personalCodePaths.map((path: string) => `- \`${path}\``).join("\n")
      : "- (none configured)";
  const workingDirectoryNote: string = context.workingDirectory
    ? `A local checkout is available at \`${context.workingDirectory}\`; use it for the reimplementation check.`
    : "No local checkout is configured; skip the reimplementation check.";
  return strip(template)
    .replaceAll("{{reviewer}}", context.reviewer)
    .replaceAll("{{prKey}}", context.prKey)
    .replaceAll("{{prUrl}}", context.prUrl)
    .replaceAll("{{personalCodePaths}}", paths)
    .replaceAll("{{workingDirectoryNote}}", workingDirectoryNote);
}

function truncatePatch(patch: string, networkAccess: boolean): string {
  if (patch.length <= MAX_PATCH_CHARS) return patch;
  const advice: string = networkAccess
    ? "use gh pr diff for the rest"
    : "base your judgment on the portion shown and say that the patch was truncated";
  return `${patch.slice(0, MAX_PATCH_CHARS)}\n... (patch truncated at ${MAX_PATCH_CHARS} characters; ${advice})`;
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

/**
 * Builds the first-look prompt that opens a new PR conversation.
 *
 * @param context Template values.
 * @param patch Full PR patch.
 * @param details PR description and review threads.
 * @returns Prompt text, tagged `[skill:first-look]`.
 */
export function firstLookPrompt(context: PromptContext, patch: string, details: PrDetails): string {
  return [
    "[skill:first-look]",
    fill(system, context),
    fill(firstLook, context),
    fill(quickVsDeep, context),
    fill(triageDepth, context),
    fill(incrementReport, context),
    fill(preScreen, context),
    fill(directives, context),
    `## PR\n\n${context.prKey}: ${context.title}\n${context.prUrl}`,
    ...detailSections(details),
    `## Patch\n\n\`\`\`diff\n${truncatePatch(patch, context.networkAccess)}\n\`\`\``,
  ].join("\n\n");
}

/**
 * Builds the follow-up prompt covering everything since the last reviewed commit.
 *
 * @param context Template values.
 * @param input Range, patch (with an optional note when it is the whole PR), activity, and details.
 * @returns Prompt text, tagged `[skill:follow-up]`.
 */
export function followUpPrompt(context: PromptContext, input: FollowUpInput): string {
  const activityText: string =
    input.activity.length > 0 ? input.activity.map((line: string) => `- ${line}`).join("\n") : "- (none)";
  const patchHeading: string = input.patchNote ? "Patch (whole PR)" : "Patch since last review";
  const note: string = input.patchNote ? `**Note:** ${input.patchNote}\n\n` : "";
  return [
    "[skill:follow-up]",
    fill(followUp, context),
    fill(feedbackAddressed, context),
    fill(triageDepth, context),
    fill(directives, context),
    `## Range\n\n${input.fromSha.slice(0, 12)}..${input.toSha.slice(0, 12)} on ${context.prKey}`,
    `## Other activity\n\n${activityText}`,
    ...detailSections(input.details),
    `## ${patchHeading}\n\n${note}\`\`\`diff\n${truncatePatch(input.patch, context.networkAccess) || "(no code changes)"}\n\`\`\``,
  ].join("\n\n");
}

/**
 * Builds a chat prompt from one or more user messages (several when they queued during a turn).
 *
 * @param messages User messages in the order typed.
 * @param context Template values; when given, the system prompt is prepended (for new agent threads).
 * @returns Prompt text, tagged `[skill:chat]`.
 */
export function chatPrompt(messages: string[], context?: PromptContext): string {
  const preamble: string[] = context ? [fill(system, context), fill(directives, context)] : [];
  return ["[skill:chat]", ...preamble, "The reviewer asks:", ...messages].join("\n\n");
}
