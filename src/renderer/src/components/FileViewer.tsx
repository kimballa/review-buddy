// Tab that shows a whole file as it is with the PR applied.

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { languageForPath } from "../../../shared/languages";
import { isMarkdownPath, linesMoved, locationText } from "../../../shared/viewers";
import type { OpenInEditorResult } from "../../../shared/types";
import type { ViewerTab } from "../../../shared/viewers";
import { highlightFile } from "../highlighter";
import { useFileContent, ViewerContext } from "../viewerContext";
import { ExternalLinkIcon } from "./icons/ExternalLinkIcon";
import { GitHubIcon } from "./icons/GitHubIcon";
import { Markdown, showSection } from "./Markdown";
import { ViewerActions } from "./ViewerActions";

/** Highlights a file's syntax to HTML; undefined until that is ready, or if the file stays plain. */
function useHighlightedFile(text: string, path: string): string | undefined {
  const [highlighted, setHighlighted] = useState<{ text: string; path: string; html?: string }>();
  useEffect(() => {
    const lang = languageForPath(path);
    if (!lang) return;
    let live = true;
    void highlightFile(text, lang).then((html) => {
      if (live) setHighlighted({ text, path, html });
    });
    return () => {
      live = false;
    };
  }, [text, path]);
  return highlighted?.text === text && highlighted.path === path ? highlighted.html : undefined;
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
  const html = useHighlightedFile(text, path);
  const numbers = useMemo(
    () =>
      text.split("\n").map((_, index) => (
        <a key={index} href={`#L${index + 1}`} tabIndex={-1}>
          {index + 1}
        </a>
      )),
    [text],
  );
  // Reusing the element keeps React from parsing the HTML again when only the marked line changes.
  const source = useMemo(
    // Shiki escapes the source text, so its HTML is safe to inject.
    () => (html === undefined ? text : <span dangerouslySetInnerHTML={{ __html: html }} />),
    [text, html],
  );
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
        {line && line <= numbers.length && (
          <mark data-focus style={{ "--line": line - 1 } as CSSProperties} />
        )}
        {source}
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
