// Conversation cards through which the agent points at diffs and files.

import { useContext, useLayoutEffect, useMemo } from "react";
import type { ReactElement } from "react";
import { focusRows, parseHunks } from "../../../shared/diffRows";
import { locationText } from "../../../shared/viewers";
import type { CodeLocation } from "../../../shared/viewers";
import { useFileDiff, ViewerContext } from "../viewerContext";
import { DiffRows } from "./DiffRows";

/** Most diff rows shown in the conversation; app.css also caps the height at this many lines. */
const MAX_CARD_ROWS = 15;

/** Lists the changes that deserve the user's attention, each linked to its diff. */
export function AttentionCard({ locations }: { locations: CodeLocation[] }): ReactElement {
  const { open } = useContext(ViewerContext);
  return (
    <div className="card">
      <div className="card-title">Worth a closer look</div>
      <ul className="attention-list">
        {locations.map(({ file, range, reason }, index) => (
          <li key={index}>
            <button
              type="button"
              className="link-button mono"
              onClick={() => open({ kind: "diff", path: file, range })}
            >
              {locationText(file, range)}
            </button>
            {reason && <div>{reason}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Shows a few lines of a diff. */
export function DiffCard({ location }: { location: CodeLocation }): ReactElement {
  const { file, range, reason } = location;
  const { prKey, headSha, open, onGrow } = useContext(ViewerContext);
  const diff = useFileDiff(prKey, file, headSha);
  const patch = diff?.ok ? diff.patch : "";
  const rows = useMemo(() => focusRows(parseHunks(patch), range, MAX_CARD_ROWS), [patch, range]);
  useLayoutEffect(() => {
    if (diff) onGrow();
  }, [diff, onGrow]);
  return (
    <div className="card">
      <div className="viewer-path">{locationText(file, range)}</div>
      {reason && <div>{reason}</div>}
      {rows.length > 0 ? (
        <div className="diff diff-excerpt" tabIndex={0}>
          <DiffRows rows={rows} range={range} />
        </div>
      ) : (
        <p className="viewer-note">
          {!diff
            ? "Loading…"
            : !diff.ok
              ? diff.error
              : diff.note || "These lines are not part of the current diff."}
        </p>
      )}
      <button type="button" className="link-button" onClick={() => open({ kind: "diff", path: file, range })}>
        See the full diff
      </button>
    </div>
  );
}

/** Invites the user to view a file. */
export function FileCard({ location }: { location: CodeLocation }): ReactElement {
  const { file, range, reason } = location;
  const { open } = useContext(ViewerContext);
  return (
    <div className="card">
      <div className="viewer-path">{locationText(file, range)}</div>
      {reason && <div>{reason}</div>}
      <button type="button" className="link-button" onClick={() => open({ kind: "file", path: file, range })}>
        View file
      </button>
    </div>
  );
}
