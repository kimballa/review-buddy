// Section ordering and automatic section-move rules for the review queue.

import { SECTION_IDS } from "./types";
import type { PrState, SectionId } from "./types";

/** Ordered PR keys for every section. */
export type SectionOrder = Record<SectionId, string[]>;

/**
 * Creates an empty order with every section present.
 *
 * @returns A fresh order with empty lists.
 */
export function emptyOrder(): SectionOrder {
  return {
    untriaged: [],
    needsReview: [],
    quickGlance: [],
    waitingOnAuthor: [],
    done: [],
  };
}

/**
 * Moves a key to a position within a section, removing it from wherever it was.
 *
 * Any section may move to any other, including backwards. `toIndex` refers to the target
 * section's list after the key has been removed and is clamped to the list bounds; a key
 * not yet present is inserted.
 *
 * @param order Current order; not mutated.
 * @param key PR key to move.
 * @param toSection Destination section.
 * @param toIndex Destination index.
 * @returns A new order.
 */
export function moveInOrder(
  order: SectionOrder,
  key: string,
  toSection: SectionId,
  toIndex: number,
): SectionOrder {
  const next: SectionOrder = emptyOrder();
  for (const section of SECTION_IDS) {
    next[section] = order[section].filter((candidate: string) => candidate !== key);
  }
  const target: string[] = next[toSection];
  const index: number = Math.max(0, Math.min(Math.trunc(toIndex), target.length));
  target.splice(index, 0, key);
  return next;
}

/**
 * Converts a drop slot into the destination index that {@link moveInOrder} expects.
 *
 * @param fromSection Section the dragged PR is in now.
 * @param fromPosition Dragged PR's index within `fromSection`.
 * @param toSection Section receiving the drop.
 * @param slot Insertion point in `toSection` counted with the dragged PR still present: 0 is
 *   before the first PR and the section's size is the end.
 * @returns The destination index, or undefined when the drop would leave the PR where it is.
 */
export function dropIndex(
  fromSection: SectionId,
  fromPosition: number,
  toSection: SectionId,
  slot: number,
): number | undefined {
  if (fromSection !== toSection) return slot;
  // Removing the dragged PR first shifts every later slot up by one.
  const index: number = fromPosition < slot ? slot - 1 : slot;
  return index === fromPosition ? undefined : index;
}

/**
 * Applies the unconditional state rule: closed and merged PRs belong in Done.
 *
 * @param current Section the PR is in now.
 * @param state Latest PR state from GitHub.
 * @returns The section the PR should be in.
 */
export function sectionForState(current: SectionId, state: PrState): SectionId {
  return state === "closed" || state === "merged" ? "done" : current;
}

/**
 * Reports whether the poller should watch PRs in a section.
 *
 * @param section Section to check.
 * @returns False for Done, true for every active section.
 */
export function isPolledSection(section: SectionId): boolean {
  return section !== "done";
}

/**
 * Narrows an untrusted string to a section id.
 *
 * @param value Candidate value from agent output or IPC.
 * @returns The section id, or undefined when unknown.
 */
export function toSectionId(value: unknown): SectionId | undefined {
  return typeof value === "string" && (SECTION_IDS as readonly string[]).includes(value)
    ? (value as SectionId)
    : undefined;
}
