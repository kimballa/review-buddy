// Positions a tooltip next to its anchor so it stays inside the window.

/** Rectangle in viewport (CSS pixel) coordinates. */
export interface Box {
  /** Left edge. */
  left: number;
  /** Top edge. */
  top: number;
  /** Width. */
  width: number;
  /** Height. */
  height: number;
}

/** Where to draw the tooltip. */
export interface TooltipPlacement {
  /** Left edge in viewport pixels. */
  left: number;
  /** Top edge in viewport pixels. */
  top: number;
  /** Which side of the anchor the tooltip is on. */
  side: "below" | "above";
}

/** Space between the anchor and the tooltip, and the minimum margin to the window edges. */
const GAP: number = 6;

/**
 * Places a tooltip centered below its anchor, flipping above when it would run off the bottom and
 * shifting sideways to stay inside the window.
 *
 * @param anchor The described element's bounding box.
 * @param width Tooltip width.
 * @param height Tooltip height.
 * @param viewportWidth Window inner width.
 * @param viewportHeight Window inner height.
 * @returns The tooltip's position; kept at least `GAP` pixels from the left and top edges even when
 *   it is larger than the window.
 */
export function placeTooltip(
  anchor: Box,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): TooltipPlacement {
  const below: number = anchor.top + anchor.height + GAP;
  const above: number = anchor.top - GAP - height;
  const fitsBelow: boolean = below + height <= viewportHeight - GAP;
  const side: "below" | "above" = fitsBelow || above < GAP ? "below" : "above";
  const centered: number = anchor.left + anchor.width / 2 - width / 2;
  const left: number = Math.max(GAP, Math.min(centered, viewportWidth - GAP - width));
  const top: number =
    side === "below" ? Math.max(GAP, Math.min(below, viewportHeight - GAP - height)) : above;
  return { left, top, side };
}
