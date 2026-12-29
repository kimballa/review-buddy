// Diff and file tabs that a PR's main content area can show beside its conversations.

import { encodePath, locateFile } from "./codeRefs";
import type { CodeRef, CodeRefLink, PrFileIndex } from "./codeRefs";
import type { DiffRange } from "./diffRows";
import type { ReviewedDiff } from "./types";

/** A file of the PR, and optionally the lines to focus on, as an agent names it. */
export interface CodeLocation {
  file: string;
  range?: DiffRange;
  /** Why the user should look; may be empty. */
  reason: string;
}

function isLine(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Validates a location an agent wrote, or returns undefined. */
export function parseLocation(value: unknown): CodeLocation | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { file, line, endLine, side, reason } = value as Record<string, unknown>;
  if (typeof file !== "string" || !file.trim()) return undefined;
  const location = { file: file.trim(), reason: typeof reason === "string" ? reason.trim() : "" };
  if (line == null) return endLine == null ? location : undefined;
  const end = endLine ?? line;
  if (!isLine(line) || !isLine(end) || end < line) return undefined;
  if (side != null && side !== "old" && side !== "new") return undefined;
  return { ...location, range: { start: line, end, side: side ?? "new" } };
}

/** Formats a location as `path:12-18`. */
export function locationText(file: string, range?: DiffRange): string {
  if (!range) return file;
  const lines = range.end > range.start ? `${range.start}-${range.end}` : range.start;
  return `${file}:${lines}${range.side === "old" ? " (old)" : ""}`;
}

/** URL scheme of links that open a file in a viewer tab. */
export const FILE_URL_SCHEME = "file-view:";

/** Links a code reference to the file it names, or returns undefined when the PR's head has no such file. */
export function resolveFileRef(
  { path, line, endLine }: CodeRef,
  index: PrFileIndex,
): CodeRefLink | undefined {
  const file = locateFile(path, index);
  if (!file) return undefined;
  const range: DiffRange | undefined = line ? { start: line, end: endLine ?? line, side: "new" } : undefined;
  return {
    url: FILE_URL_SCHEME + encodeURIComponent(file) + (range ? `#${range.start}-${range.end}` : ""),
    label: `View ${locationText(file, range)}`,
  };
}

/** Reads a link made by {@link resolveFileRef}. */
export function parseFileUrl(url: string): ViewerTarget | undefined {
  const match = /^file-view:([^#]+)(?:#(\d+)-(\d+))?$/.exec(url);
  if (!match) return undefined;
  try {
    return {
      kind: "file",
      path: decodeURIComponent(match[1]),
      ...(match[2] && { range: { start: Number(match[2]), end: Number(match[3]), side: "new" } }),
    };
  } catch {
    return undefined;
  }
}

/** `files` lists the files the PR changes. */
export type ViewerKind = "diff" | "file" | "files";

/** What a tab shows. */
export interface ViewerTarget {
  kind: ViewerKind;
  /** Repository-relative path; empty for `files`. */
  path: string;
  /** Lines to scroll to and highlight. */
  range?: DiffRange;
  /** Section of a Markdown file to show in its preview, as a link names it. */
  section?: string;
  /** Comparison that the range's line numbers refer to, when an agent gave them. */
  reviewed?: ReviewedDiff;
}

/** Whether a target's lines may have moved since the agent read them. */
export function linesMoved(
  { kind, range, reviewed }: ViewerTarget,
  current: { headSha: string; baseSha: string },
): boolean {
  if (!range) return false;
  if (!reviewed) return kind === "diff";
  if (reviewed.head !== current.headSha) return true;
  return range.side === "old" && (!reviewed.base || reviewed.base !== current.baseSha);
}

/**
 * Resolves a link in a repository document.
 *
 * @param href Link target as written.
 * @param path Repository-relative path of the document.
 * @returns The path it names, with any lines or section; undefined for links out of the repository.
 */
export function resolveDocumentLink(
  href: string,
  path: string,
): { path: string; range?: DiffRange; section?: string } | undefined {
  if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return undefined;
  try {
    const { pathname, hash } = new URL(href, "https://repository/" + encodePath(path));
    const fragment = decodeURIComponent(hash.slice(1));
    const lines = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
    const start = Number(lines?.[1]);
    return {
      path: decodeURIComponent(pathname.slice(1)),
      ...(lines && { range: { start, end: Number(lines[2] ?? start), side: "new" } }),
      ...(fragment && !lines && { section: fragment }),
    };
  } catch {
    return undefined;
  }
}

/** Finds which heading a section link names, given the headings' text, as GitHub names sections. */
export function findSection(section: string, headings: string[]): number {
  const seen = new Map<string, number>();
  return headings.findIndex((heading) => {
    const slug = heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return section.toLowerCase() === (count ? `${slug}-${count}` : slug);
  });
}

/** A request from the agent to show something in a PR's preview tab. */
export interface OpenViewerEvent extends ViewerTarget {
  prKey: string;
}

export interface ViewerTab extends ViewerTarget {
  id: number;
  /** The next target opened replaces a preview tab. At most one tab is a preview. */
  preview: boolean;
  /** Changes each time the tab is asked to show its range, so that it scrolls there again. */
  request: number;
}

/** One PR's viewer tabs. */
export interface ViewerTabs {
  tabs: ViewerTab[];
  /** Tab on screen; undefined shows the conversation or issues. */
  active?: number;
  nextId: number;
}

export const NO_VIEWERS: ViewerTabs = { tabs: [], nextId: 1 };

/** Shows a target in the tab it already has, or else in the preview tab, or a permanent one if `preview` is false. */
export function openViewer(state: ViewerTabs, target: ViewerTarget, preview = true): ViewerTabs {
  const { tabs, nextId } = state;
  const { kind, path, range, section, reviewed } = target;
  const open = tabs.find((tab) => tab.kind === kind && tab.path === path);
  const tab: ViewerTab = {
    id: open?.id ?? nextId,
    kind,
    path,
    range,
    section,
    reviewed,
    preview: preview && (open?.preview ?? true),
    request: nextId,
  };
  const replaced = open ?? (preview ? tabs.find((other) => other.preview) : undefined);
  return {
    tabs: replaced ? tabs.map((other) => (other === replaced ? tab : other)) : [...tabs, tab],
    active: tab.id,
    nextId: nextId + 1,
  };
}

/** Keeps a preview tab open until the user closes it. */
export function keepViewer(state: ViewerTabs, id: number): ViewerTabs {
  return { ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, preview: false } : tab)) };
}

/** Returns to the conversation or issues, leaving the tabs open. */
export function hideViewer(state: ViewerTabs): ViewerTabs {
  return { ...state, active: undefined };
}

/** Closes a tab. If it was on screen, the conversation or issues return. */
export function closeViewer(state: ViewerTabs, id: number): ViewerTabs {
  return {
    ...state,
    tabs: state.tabs.filter((tab) => tab.id !== id),
    active: state.active === id ? undefined : state.active,
  };
}

/** Tab title. */
export function viewerTitle({ kind, path }: ViewerTarget): string {
  if (kind === "files") return "Diff";
  const name = path.slice(path.lastIndexOf("/") + 1);
  return kind === "diff" ? `Diff: ${name}` : name;
}

/** Orders paths as a file browser does: at each level, directories before files, each by name (case-sensitive). */
export function comparePaths(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  const level = left.findIndex((name, index) => name !== right[index]);
  if (level < 0) return left.length - right.length;
  const leftIsFile = level === left.length - 1;
  const rightIsFile = level >= right.length - 1;
  if (leftIsFile !== rightIsFile) return leftIsFile ? 1 : -1;
  return left[level] < right[level] ? -1 : 1;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}
