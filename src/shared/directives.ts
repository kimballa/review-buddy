// Parses the structured `reviewbuddy-*` fenced blocks that agents embed in markdown replies.

import { fromMarkdown } from "mdast-util-from-markdown";
import { isPollInterval } from "./settings";
import { toSectionId } from "./sections";
import { RECOMMENDATIONS, RECOMMENDATION_TITLES, SECTION_TITLES } from "./types";
import { parseLocation } from "./viewers";
import type { CodeLocation } from "./viewers";
import type { IssueResolution, ProposableConfigKey, Recommendation, SectionId } from "./types";

/** Fence language for a classification directive. */
export const CLASSIFICATION_LANG: string = "reviewbuddy-classification";
/** Fence language for a config proposal directive. */
export const PROPOSAL_LANG: string = "reviewbuddy-config-proposal";

/** Fence language for the questions-for-the-implementer directive. */
export const QUESTIONS_LANG: string = "reviewbuddy-questions";

/** Fence language for specialists awaiting explicit user approval. */
export const ADDITIONAL_REVIEWERS_LANG: string = "reviewbuddy-additional-reviewers";

/** Fence language for the verdict on an issue the coding agent responded to. */
export const ISSUE_DECISION_LANG: string = "reviewbuddy-issue-decision";

/** Fence language for the list of changes that deserve the user's attention. */
export const ATTENTION_LANG: string = "reviewbuddy-attention";

/** Fence language for a card that shows a few lines of a diff. */
export const DIFF_LANG: string = "reviewbuddy-diff";

/** Fence language for a card that invites the user to view a file. */
export const FILE_LANG: string = "reviewbuddy-file";

/** Verdict on a disputed issue, optionally correcting an issue that stays open. */
export interface IssueDecision {
  decision: "open" | IssueResolution;
  body?: string;
  priority?: string;
}

/** Agent decision about which section a PR belongs in. */
export interface ClassificationDirective {
  /** Destination section. */
  section: SectionId;
  /** Triage tag such as "Trivial" or "Security, auth, permissions"; may be empty. */
  tag: string;
  /** Why the agent chose this section and recommendation. */
  reason: string;
  /** Advice about the whole PR as it stands now, not just the latest push; absent in older replies. */
  recommendation?: Recommendation;
  /** Replacement PR summary in markdown; empty keeps the existing summary. */
  summary: string;
}

/** Agent request to change a config value, subject to user approval. */
export interface ProposalDirective {
  /** Config key to change. */
  key: ProposableConfigKey;
  /** Proposed value. */
  value: string | number | string[];
  /** Why the agent proposes it. */
  reason: string;
}

/** Questions the reviewer may want to put to the PR's author; shown as a card the user may post as a PR comment; the agent never posts. */
export interface QuestionsDirective {
  /** Concrete questions, in the order the agent asked them; never empty. */
  questions: string[];
}

/** Directives found in one agent reply. */
export interface ParsedDirectives {
  /** Last valid classification in the reply, if any. */
  classification?: ClassificationDirective;
  /** Every valid config proposal in the reply. */
  proposals: ProposalDirective[];
  /** Last valid questions block in the reply, if any. */
  questions?: QuestionsDirective;
  /** Additional reviewer names in priority order, when present. */
  additionalReviewers?: string[];
  /** Last valid issue decision, applied only when answering the coding agent. */
  issueDecision?: IssueDecision;
  /** Number of `reviewbuddy-*` blocks that were malformed or of an unknown kind, and so ignored. */
  rejected: number;
}

/** Returns complete top-level directive fences and their source positions. */
export function directiveBlocks(
  markdown: string,
): Array<{ lang: string; body: string; offset: number; end: number }> {
  if (!markdown.includes("reviewbuddy-")) return [];
  return fromMarkdown(markdown).children.flatMap((node) => {
    if (node.type !== "code" || !node.lang?.startsWith("reviewbuddy-")) return [];
    const offset = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (offset === undefined || end === undefined) return [];
    const source = markdown.slice(offset, end);
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(source)?.[1];
    const lastLine = source.slice(Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r")) + 1);
    const closer = /^ {0,3}(`+|~+)[ \t]*$/.exec(lastLine)?.[1];
    if (!opener || !closer?.startsWith(opener)) return [];
    return [{ lang: node.lang, body: node.value, offset, end }];
  });
}

/** Removes directive blocks, or only those of one kind. */
export function withoutDirectives(markdown: string, lang?: string): string {
  let result = markdown;
  for (const block of directiveBlocks(markdown).reverse()) {
    if (!lang || block.lang === lang) result = result.slice(0, block.offset) + result.slice(block.end);
  }
  return result.trim();
}

/** Validates an issue decision block body. */
export function parseIssueDecision(body: string): IssueDecision | undefined {
  const data: unknown = safeJson(body);
  if (typeof data !== "object" || data === null) return undefined;
  const { decision, body: text, priority } = data as Record<string, unknown>;
  if (decision !== "open" && decision !== "fixed" && decision !== "notWorthFixing") return undefined;
  return {
    decision,
    ...(asString(text).trim() && { body: asString(text).trim() }),
    ...(asString(priority).trim() && { priority: asString(priority).trim() }),
  };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Validates a classification block body.
 *
 * @param body JSON text from inside the fence.
 * @returns The directive, or undefined when the JSON or section is invalid.
 */
export function parseClassification(body: string): ClassificationDirective | undefined {
  const data: unknown = safeJson(body);
  if (typeof data !== "object" || data === null) return undefined;
  const record: Record<string, unknown> = data as Record<string, unknown>;
  const section: SectionId | undefined = toSectionId(record.section);
  if (!section) return undefined;
  const recommendation: Recommendation | undefined = RECOMMENDATIONS.find(
    (id) => id === record.recommendation,
  );
  return {
    section,
    tag: asString(record.tag),
    reason: asString(record.reason),
    summary: asString(record.summary),
    ...(recommendation && { recommendation }),
  };
}

const CLASSIFICATION_TITLES = { ...SECTION_TITLES, ...RECOMMENDATION_TITLES };

/** Separates an agent's previous classification from its reasoning for display. */
export function classificationReason(reason: string): { previous?: string; detail: string } {
  const match = /^\s*Was [`*]*([^:`*]+?)[`*]*:\s*/i.exec(reason);
  const previous = match
    ? Object.entries(CLASSIFICATION_TITLES).find(([id, title]) =>
        [id.toLowerCase(), title.toLowerCase()].includes(match[1].trim().toLowerCase()),
      )?.[1]
    : undefined;
  return { previous, detail: previous && match ? reason.slice(match[0].length) : reason };
}

/** Formats saved activity messages that recorded only the destination section. */
export function displayReclassification(body: string): string {
  const legacy = /^Reclassified → (?=\*\*)/;
  if (!legacy.test(body)) return body;

  const summary = body.replace(legacy, "Reclassified: ");
  const header = /^Reclassified: \*\*[^*]+\*\* at .+?; latest update by .+?\. (?=Was )/i.exec(summary);
  if (!header) return summary;

  const { previous, detail } = classificationReason(summary.slice(header[0].length));
  return previous ? `${header[0]}Was ${previous}:${detail ? " " + detail : ""}` : summary;
}

/**
 * Validates a questions block body: `{"questions": ["...", "..."]}`. Blank and non-string entries
 * are dropped.
 *
 * @param body JSON text from inside the fence.
 * @returns The directive, or undefined when the JSON is invalid or no question remains.
 */
export function parseQuestions(body: string): QuestionsDirective | undefined {
  const data: unknown = safeJson(body);
  if (typeof data !== "object" || data === null) return undefined;
  const list: unknown = (data as Record<string, unknown>).questions;
  if (!Array.isArray(list)) return undefined;
  const questions: string[] = list
    .filter((item: unknown): item is string => typeof item === "string")
    .map((item: string) => item.trim())
    .filter((item: string) => item !== "");
  return questions.length ? { questions } : undefined;
}

/** Validates an attention block body, `{"locations": [...]}`, dropping invalid locations. */
export function parseAttention(body: string): CodeLocation[] | undefined {
  const data: unknown = safeJson(body);
  if (typeof data !== "object" || data === null) return undefined;
  const { locations } = data as Record<string, unknown>;
  if (!Array.isArray(locations)) return undefined;
  const valid = locations.flatMap((item: unknown) => parseLocation(item) ?? []);
  return valid.length ? valid : undefined;
}

/** Validates the body of a diff or file card. */
export function parseLocationCard(body: string): CodeLocation | undefined {
  return parseLocation(safeJson(body));
}

/** Validates an additional-reviewers block containing a nonempty list of exact names. */
export function parseAdditionalReviewers(body: string): string[] | undefined {
  const data: unknown = safeJson(body);
  if (typeof data !== "object" || data === null) return undefined;
  const names: unknown = (data as Record<string, unknown>).reviewers;
  if (
    !Array.isArray(names) ||
    !names.length ||
    !names.every(
      (name): name is string => typeof name === "string" && name.trim() === name && name.length > 0,
    )
  )
    return undefined;
  return [...new Set(names)];
}

/**
 * Validates a config proposal block body against the keys agents may change.
 *
 * @param body JSON text from inside the fence.
 * @returns The directive, or undefined when the key or value type is not allowed.
 */
export function parseProposal(body: string): ProposalDirective | undefined {
  return validateProposal(safeJson(body));
}

export function validateProposal(data: unknown): ProposalDirective | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const record: Record<string, unknown> = data as Record<string, unknown>;
  const reason: string = asString(record.reason);
  const value: unknown = record.value;
  switch (record.key) {
    case "personal_code_paths":
      if (Array.isArray(value) && value.every((item: unknown) => typeof item === "string")) {
        return { key: "personal_code_paths", value: value as string[], reason };
      }
      return undefined;
    case "poll_interval_seconds":
      if (isPollInterval(value)) {
        return { key: "poll_interval_seconds", value, reason };
      }
      return undefined;
    case "default_repo":
      if (typeof value === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
        return { key: "default_repo", value, reason };
      }
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Extracts directives from an agent's markdown reply; malformed blocks are ignored.
 *
 * @param markdown Agent reply.
 * @returns The last valid block of each kind and all config proposals.
 */
export function parseDirectives(markdown: string): ParsedDirectives {
  const result: ParsedDirectives = { proposals: [], rejected: 0 };
  for (const { lang, body } of directiveBlocks(markdown)) {
    if (lang === CLASSIFICATION_LANG) {
      const classification: ClassificationDirective | undefined = parseClassification(body);
      if (classification) result.classification = classification;
      else result.rejected += 1;
    } else if (lang === QUESTIONS_LANG) {
      const questions: QuestionsDirective | undefined = parseQuestions(body);
      if (questions) result.questions = questions;
      else result.rejected += 1;
    } else if (lang === ADDITIONAL_REVIEWERS_LANG) {
      const reviewers = parseAdditionalReviewers(body);
      if (reviewers) result.additionalReviewers = reviewers;
      else result.rejected += 1;
    } else if (lang === ISSUE_DECISION_LANG) {
      const decision = parseIssueDecision(body);
      if (decision) result.issueDecision = decision;
      else result.rejected += 1;
    } else if (lang === ATTENTION_LANG) {
      if (!parseAttention(body)) result.rejected += 1;
    } else if (lang === DIFF_LANG || lang === FILE_LANG) {
      if (!parseLocationCard(body)) result.rejected += 1;
    } else if (lang === PROPOSAL_LANG) {
      const proposal: ProposalDirective | undefined = parseProposal(body);
      if (proposal) result.proposals.push(proposal);
      else result.rejected += 1;
    } else {
      result.rejected += 1;
    }
  }
  return result;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
