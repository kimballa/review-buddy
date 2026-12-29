// Tab that shows a whole file as it is with the PR applied.

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { languageForPath } from "../../../shared/languages";
import { isMarkdownPath, linesMoved, locationText } from "../../../shared/viewers";
import type { OpenInEditorResult } from "../../../shared/types";
import type { ViewerTab } from "../../../shared/viewers";
import { highlightLines } from "../highlighter";
import { useFileContent, ViewerContext } from "../viewerContext";
import { ExternalLinkIcon } from "./icons/ExternalLinkIcon";
import { GitHubIcon } from "./icons/GitHubIcon";
import { Markdown, showSection } from "./Markdown";
import { ViewerActions } from "./ViewerActions";

/** Highlights a file's syntax; undefined until that is ready, or if the file stays plain. */
function useHighlightedLines(text: string, path: string): string[] | undefined {
  const [highlighted, setHighlighted] = useState<{ text: string; path: string; lines?: string[] }>();
  useEffect(() => {
    const lang = languageForPath(path);
    if (!lang) return;
    let live = true;
    void highlightLines(text, lang).then((lines) => {
      if (live) setHighlighted({ text, path, lines });
    });
    return () => {
      live = false;
    };
  }, [text, path]);
  return highlighted?.text === text && highlighted.path === path ? highlighted.lines : undefined;
}

/** Numbered source text, with `line` marked. Each number links to its line. */
function SourceText({
  text: fileText,
  path,
  line,
  selectLine,
}: {
  text: string;
  path: string;
  line?: number;
  selectLine: (line: number) => void;
}): ReactElement {
  const text = fileText.replace(/\n$/, "");
  const highlighted = useHighlightedLines(text, path);
  const { numbers, before, focus, after } = useMemo(() => {
    const lines = text.split("\n");
    // Every part ends in a newline, so a blank line at the edge of a part keeps its height.
    const part = (start: number, end?: number): ReactNode => {
      const content = (highlighted ?? lines)
        .slice(start, end)
        .map((line) => line + "\n")
        .join("");
      // Shiki escapes the source text, so its HTML is safe to inject.
      return highlighted ? <span dangerouslySetInnerHTML={{ __html: content }} /> : content;
    };
    const start = line ? line - 1 : lines.length;
    return {
      numbers: lines.map((_, index) => (
        <a key={index} href={`#L${index + 1}`} tabIndex={-1}>
          {index + 1}
        </a>
      )),
      before: part(0, start),
      focus: start < lines.length && part(start, start + 1),
      after: part(start + 1),
    };
  }, [text, highlighted, line]);
  return (
    <div className="file-text">
      <pre
        className="file-lines"
        onClick={(event) => {
          event.preventDefault();
          if (event.target instanceof HTMLAnchorElement) selectLine(Number(event.target.textContent));
        }}
      >
        {numbers}
      </pre>
      <pre className="shiki">
        {before}
        {focus && <mark data-focus>{focus}</mark>}
        {after}
      </pre>
    </div>
  );
}

/** GitHub URL of a line in a file. GitHub shows Markdown lines only in the plain view. */
function lineUrl(url: string, line?: number): string {
  return line ? `${url}?plain=1#L${line}` : url;
}

export function FileViewer({ tab }: { tab: ViewerTab }): ReactElement {
  const { path, request, section } = tab;
  // Line the user clicked. A later request for the file replaces it.
  const [selected, setSelected] = useState<{ request: number; line: number }>();
  const viewer = useContext(ViewerContext);
  const { prKey, headSha } = viewer;
  const moved = linesMoved(tab, viewer);
  const range = moved ? undefined : tab.range;
  const line = selected?.request === request ? selected.line : range?.start;
  const file = useFileContent(prKey, path, headSha);
  // The user's last choice. A later request for a line needs the source, and one for a section the preview.
  const [preview, setPreview] = useState({ request: 0, on: false });
  const previewing =
    isMarkdownPath(path) && (preview.request === request ? preview.on : !!section || (preview.on && !range));
  const [opened, setOpened] = useState<OpenInEditorResult>();
  const openInEditor = async (): Promise<void> => {
    setOpened(await window.reviewBuddy.openInEditor(prKey, path, line));
  };
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    body.current?.querySelector("[data-focus]")?.scrollIntoView({ block: "center" });
    if (section) showSection(body.current?.querySelector(".md") ?? null, section);
  }, [request, file, section]);

  return (
    <>
      <div className="viewer-bar">
        <h2 className="viewer-heading">
          <span className="viewer-title">
            <bdi>{path}</bdi>
          </span>
          {opened?.ok && opened.readOnly && <span>(read-only)</span>}
        </h2>
        {isMarkdownPath(path) && (
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={previewing}
              onChange={(event) => setPreview({ request, on: event.target.checked })}
            />
            Preview
          </label>
        )}
        <ViewerActions
          actions={[
            {
              label: "Open in editor",
              icon: <ExternalLinkIcon />,
              disabled: !file?.ok,
              run: () => void openInEditor(),
            },
            {
              label: "Open in GitHub",
              icon: <GitHubIcon />,
              disabled: !file?.ok,
              run: () => file?.ok && void window.reviewBuddy.openExternal(lineUrl(file.url, line)),
            },
          ]}
        />
      </div>
      {opened && !opened.ok && (
        <p className="viewer-note" role="status">
          {opened.error}
        </p>
      )}
      <div className="viewer-body" ref={body} tabIndex={0}>
        {!file && <p className="viewer-note">Loading…</p>}
        {file && !file.ok && <p className="viewer-note">{file.error}</p>}
        {file?.ok && moved && !previewing && (
          <p className="viewer-note">
            The PR has changed since the agent read {locationText(path, tab.range)}, so the lines may have
            moved.
          </p>
        )}
        {file?.ok &&
          (previewing ? (
            <div className="file-preview">
              <Markdown source={file.text} renderDirectives={false} document={file} />
            </div>
          ) : (
            <SourceText
              text={file.text}
              path={path}
              line={line}
              selectLine={(clicked) => setSelected({ request, line: clicked })}
            />
          ))}
      </div>
    </>
  );
}
