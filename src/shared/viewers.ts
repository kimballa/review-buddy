// Diff and file tabs that a PR's main content area can show beside its conversations.

import { locateFile } from "./codeRefs";
import type { CodeRef, CodeRefLink, PrFileIndex } from "./codeRefs";
import type { DiffRange } from "./diffRows";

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

export type ViewerKind = "diff" | "file";

/** What a tab shows. */
export interface ViewerTarget {
  kind: ViewerKind;
  /** Repository-relative path. */
  path: string;
  /** Lines to scroll to and highlight. */
  range?: DiffRange;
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
  const { kind, path, range } = target;
  const open = tabs.find((tab) => tab.kind === kind && tab.path === path);
  const tab: ViewerTab = {
    id: open?.id ?? nextId,
    kind,
    path,
    range,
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
  const name = path.slice(path.lastIndexOf("/") + 1);
  return kind === "diff" ? `Diff: ${name}` : name;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}
