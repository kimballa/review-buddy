// Parses the structured `reviewbuddy-*` fenced blocks that agents embed in markdown replies.

import { toSectionId } from "./sections";
import type { ProposableConfigKey, SectionId } from "./types";

/** Fence language for a classification directive. */
export const CLASSIFICATION_LANG: string = "reviewbuddy-classification";
/** Fence language for a config proposal directive. */
export const PROPOSAL_LANG: string = "reviewbuddy-config-proposal";

/** Agent decision about which section a PR belongs in. */
export interface ClassificationDirective {
  /** Destination section. */
  section: SectionId;
  /** Triage tag such as "Trivial" or "Security, auth, permissions"; may be empty. */
  tag: string;
  /** Why the agent chose this section. */
  reason: string;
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

/** Directives found in one agent reply. */
export interface ParsedDirectives {
  /** Last valid classification in the reply, if any. */
  classification?: ClassificationDirective;
  /** Every valid config proposal in the reply. */
  proposals: ProposalDirective[];
  /** Number of `reviewbuddy-*` blocks that were malformed or of an unknown kind, and so ignored. */
  rejected: number;
}

const FENCE_PATTERN: RegExp = /```(reviewbuddy-[a-z-]+)[^\n]*\n([\s\S]*?)```/g;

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
  return {
    section,
    tag: asString(record.tag),
    reason: asString(record.reason),
    summary: asString(record.summary),
  };
}

/**
 * Validates a config proposal block body against the keys agents may change.
 *
 * @param body JSON text from inside the fence.
 * @returns The directive, or undefined when the key or value type is not allowed.
 */
export function parseProposal(body: string): ProposalDirective | undefined {
  const data: unknown = safeJson(body);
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
      if (typeof value === "number" && Number.isFinite(value) && value >= 15) {
        return { key: "poll_interval_seconds", value: Math.round(value), reason };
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
 * @returns The classification (last one wins) and all proposals.
 */
export function parseDirectives(markdown: string): ParsedDirectives {
  const result: ParsedDirectives = { proposals: [], rejected: 0 };
  for (const match of markdown.matchAll(FENCE_PATTERN)) {
    const [, lang, body] = match;
    if (lang === CLASSIFICATION_LANG) {
      const classification: ClassificationDirective | undefined = parseClassification(body);
      if (classification) result.classification = classification;
      else result.rejected += 1;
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
