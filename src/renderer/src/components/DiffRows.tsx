import type { PointerEvent, ReactElement } from "react";
import { inRange } from "../../../shared/diffRows";
import type { DiffCell, DiffRange, DiffRow, DiffSide } from "../../../shared/diffRows";

function Cell({ cell, side }: { cell: DiffCell | undefined; side: DiffSide }): ReactElement {
  const kind = !cell ? "empty" : !cell.changed ? "context" : side === "old" ? "removed" : "added";
  return (
    <div className="diff-cell" data-kind={kind}>
      <span className="diff-line">{cell?.line}</span>
      <span className="diff-sign">{kind === "removed" ? "-" : kind === "added" ? "+" : ""}</span>
      <span className="diff-text">
        {cell?.segments.map(({ text, mark }, index) =>
          mark ? <mark key={index}>{text}</mark> : <span key={index}>{text}</span>,
        )}
        {/* Without a break, copying would drop the blank line. */}
        {cell && !cell.segments.some(({ text }) => text) && <br />}
        {cell?.noNewline && <span className="diff-no-newline"> No newline at end of file</span>}
      </span>
    </div>
  );
}

/** Limits a text selection to the side it starts on; app.css reads the attribute. */
export function selectOneSide(event: PointerEvent<HTMLElement>): void {
  const cell = event.target instanceof Element && event.target.closest(".diff-cell");
  const side = cell && (cell.nextElementSibling ? "old" : "new");
  if (!side || event.currentTarget.dataset.side === side) return;
  // A selection left on the other side would keep a new one from starting.
  getSelection()?.removeAllRanges();
  event.currentTarget.dataset.side = side;
}

/** Rows of a side-by-side diff, with the base on the left. Rows in `range` are highlighted. */
export function DiffRows({ rows, range }: { rows: DiffRow[]; range?: DiffRange }): ReactElement {
  return (
    <>
      {rows.map((row, index) => (
        <div key={index} className="diff-row" data-focus={inRange(row, range) || undefined}>
          <Cell cell={row.old} side="old" />
          <Cell cell={row.new} side="new" />
        </div>
      ))}
    </>
  );
}
