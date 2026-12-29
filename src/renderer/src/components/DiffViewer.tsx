// Tab that shows one file's changes in the PR side by side.

import { useContext, useLayoutEffect, useMemo, useRef } from "react";
import type { ReactElement } from "react";
import { inRange, markWhitespace, parseHunks } from "../../../shared/diffRows";
import { linesMoved, locationText } from "../../../shared/viewers";
import type { ViewerTab } from "../../../shared/viewers";
import { useFileDiff, ViewerContext } from "../viewerContext";
import { DiffRows, selectOneSide } from "./DiffRows";
import { GitHubIcon } from "./icons/GitHubIcon";
import { ViewerActions } from "./ViewerActions";

export function DiffViewer({ tab }: { tab: ViewerTab }): ReactElement {
  const { path, request } = tab;
  const viewer = useContext(ViewerContext);
  const { open } = viewer;
  const moved = linesMoved(tab, viewer);
  const range = moved ? undefined : tab.range;
  const diff = useFileDiff(path);
  const patch = diff?.ok ? diff.patch : "";
  const hunks = useMemo(() => markWhitespace(parseHunks(patch)), [patch]);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    body.current?.querySelector("[data-focus]")?.scrollIntoView({ block: "center" });
  }, [request, hunks]);
  const missing =
    range && hunks.length > 0 && !hunks.some(({ rows }) => rows.some((row) => inRange(row, range)));

  return (
    <>
      <div className="viewer-bar">
        <h2 className="viewer-heading">
          <span>Diff:</span>
          <span className="viewer-title">
            <bdi>
              {diff?.ok && diff.previousPath && `${diff.previousPath} → `}
              {diff?.ok ? diff.path : path}
            </bdi>
          </span>
        </h2>
        <ViewerActions
          actions={[
            {
              label: "View file",
              disabled: !diff?.ok || diff.removed,
              run: () => diff?.ok && open({ kind: "file", path: diff.path }, false),
            },
            {
              label: "Open in GitHub",
              icon: <GitHubIcon />,
              disabled: !diff?.ok,
              run: () => diff?.ok && void window.reviewBuddy.openExternal(diff.url),
            },
          ]}
        />
      </div>
      <div className="viewer-body" ref={body} tabIndex={0} onPointerDown={selectOneSide}>
        {!diff && <p className="viewer-note">Loading…</p>}
        {diff && !diff.ok && <p className="viewer-note">{diff.error}</p>}
        {diff?.ok && diff.note && <p className="viewer-note">{diff.note}</p>}
        {diff?.ok && moved && (
          <p className="viewer-note">
            The diff has changed since the agent read {locationText(path, tab.range)}, so the lines may have
            moved.
          </p>
        )}
        {missing && (
          <p className="viewer-note">{locationText(path, range)} is not part of the current diff.</p>
        )}
        {hunks.map(({ header, rows }, index) => (
          <div key={index} className="diff">
            <div className="diff-hunk">{header}</div>
            <DiffRows rows={rows} range={range} />
          </div>
        ))}
      </div>
    </>
  );
}
