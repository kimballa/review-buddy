// Thick (multi-line) queue row for one PR: CI dot, title, repo/number, thread counter, GitHub link.

import type { DragEvent, ReactElement } from "react";
import type { AgentActivity, TrackedPr } from "../../../shared/types";
import { CiIndicator } from "./CiIndicator";
import { PrLink } from "./PrLink";
import { TagChips } from "./TagChips";
import { Tooltip } from "./Tooltip";

/** Where a dragged row would land relative to this row. */
export type DropSide = "before" | "after";

/** Props for a queue row. */
export interface PrRowProps {
  /** PR to show. */
  pr: TrackedPr;
  /** Whether this row is selected. */
  selected: boolean;
  /** Agent activity for this PR, if any. */
  activity: AgentActivity | undefined;
  needsApproval: boolean;
  unseenPermissionTimeout: boolean;
  /** Whether this row is being dragged. */
  dragging: boolean;
  /** Selects the row. */
  onSelect: () => void;
  /** Starts dragging this row. */
  onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  /** Ends a drag that started on this row. */
  onDragEnd: () => void;
  /** Reports a drag hovering this row and which half it is over. */
  onDragOver: (event: DragEvent<HTMLDivElement>, side: DropSide) => void;
  /** Drops onto this row. */
  onDrop: (event: DragEvent<HTMLDivElement>, side: DropSide) => void;
}

function sideOf(event: DragEvent<HTMLDivElement>): DropSide {
  const rect: DOMRect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

const COMET_TRAIL_LENGTHS = Array.from({ length: 25 }, (_, index) => 78 - index * 3);

function CardComets({ kind }: { kind: "working" | "attention" }): ReactElement {
  return (
    <svg className={`row-comets row-comets--${kind}`} aria-hidden="true">
      <g className="comet-trail">
        {COMET_TRAIL_LENGTHS.map((length) => (
          <rect key={length} pathLength={1000} style={{ "--comet-length": length } as React.CSSProperties} />
        ))}
      </g>
      <rect className="comet-halo" pathLength={1000} />
      <rect className="comet-head" pathLength={1000} />
    </svg>
  );
}

/**
 * Renders one PR as a draggable, selectable thick row.
 *
 * @param props Row data and handlers.
 * @returns The row element.
 */
export function PrRow(props: PrRowProps): ReactElement {
  const { pr, activity } = props;
  const label = `${pr.repo.split("/")[1]}#${pr.number}`;
  const classes: string[] = ["row"];
  if (props.selected) classes.push("selected");
  const needsAttention = props.needsApproval || props.unseenPermissionTimeout;
  const reviewUpdated = !needsAttention && pr.reviewUpdateMessageId !== undefined;
  const working = !!(activity?.running || activity?.runningReviewers?.length);
  if (needsAttention) classes.push("needs-approval");
  if (reviewUpdated) classes.push("review-updated");
  if (working) classes.push("working");
  if (props.dragging) classes.push("dragging");
  const agentLabel: string | undefined = working
    ? "working…"
    : activity?.pendingFollowUp
      ? "pending"
      : undefined;
  const row = (
    <div
      className={classes.join(" ")}
      role="option"
      aria-selected={props.selected}
      tabIndex={0}
      draggable
      onClick={props.onSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          props.onSelect();
        }
      }}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onDragOver={(event) => props.onDragOver(event, sideOf(event))}
      onDrop={(event) => props.onDrop(event, sideOf(event))}
    >
      <CardComets kind="working" />
      {needsAttention && !props.selected && <CardComets kind="attention" />}
      <span className="ci">
        <CiIndicator status={pr.ciStatus} lastResult={pr.lastCiResult} detail={pr.ciDetail} />
      </span>
      <span className="row-title">{pr.title}</span>
      <Tooltip content="Open on GitHub">
        <button
          className="row-link"
          aria-label={`Open ${pr.key} on GitHub`}
          onClick={(event) => {
            event.stopPropagation();
            void window.reviewBuddy.openExternal(pr.url);
          }}
        >
          ↗
        </button>
      </Tooltip>
      <Tooltip content="Stop tracking this PR">
        <button
          className="row-link stop-tracking"
          aria-label="Stop tracking this PR"
          onClick={(event) => {
            event.stopPropagation();
            void window.reviewBuddy.stopTracking(pr.key);
          }}
        >
          ×
        </button>
      </Tooltip>
      <span className="row-meta">
        <PrLink url={pr.url} prKey={pr.key} text={label} />
        <span>@{pr.author}</span>
      </span>
      <span className="row-meta">
        {needsAttention && <span className="chip needs-attention">Needs attention</span>}
        {pr.threadsTotal > 0 && (
          <Tooltip content={`${pr.threadsUnresolved} of ${pr.threadsTotal} of your threads unresolved`}>
            <span className={`chip${pr.threadsUnresolved > 0 ? " threads-open" : ""}`}>
              {pr.threadsUnresolved}/{pr.threadsTotal} open
            </span>
          </Tooltip>
        )}
        {pr.state !== "open" && <span className={`chip state-${pr.state}`}>{pr.state}</span>}
        <TagChips pr={pr} />
        {agentLabel && <span className="chip agent">{agentLabel}</span>}
      </span>
    </div>
  );
  const status = props.needsApproval
    ? " · Agent approval needed"
    : props.unseenPermissionTimeout
      ? " · Permission escalation timed out"
      : reviewUpdated
        ? " · Review updated"
        : "";
  return <Tooltip content={`${label}: ${pr.title}${status}`}>{row}</Tooltip>;
}
