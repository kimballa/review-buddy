// CI status dot: color is the last completed run's result (yellow before any); it breathes while CI runs.

import type { ReactElement } from "react";
import { ciIndicator } from "../../../shared/ciStatus";
import type { CiIndicatorState } from "../../../shared/ciStatus";
import type { CiResult, CiStatus } from "../../../shared/types";
import { Tooltip } from "./Tooltip";

/** Props for the CI indicator. */
export interface CiIndicatorProps {
  /** Current rolled-up status. */
  status: CiStatus;
  /** Result of the last completed run, or null before any completed. */
  lastResult: CiResult | null;
  /** Detail shown in the tooltip and accessible label. */
  detail: string;
}

/**
 * Renders the CI status dot with an accessible label and tooltip.
 *
 * @param props Current status, last completed result, and detail.
 * @returns The indicator element.
 */
export function CiIndicator({ status, lastResult, detail }: CiIndicatorProps): ReactElement {
  const state: CiIndicatorState = ciIndicator(status, lastResult, detail);
  return (
    <Tooltip content={state.label}>
      <span
        className="ci-dot"
        data-color={state.color}
        data-breathing={state.breathing}
        role="img"
        aria-label={state.label}
      />
    </Tooltip>
  );
}
