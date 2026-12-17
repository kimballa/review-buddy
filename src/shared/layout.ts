// Width limits for the resizable queue column.

/** Queue column width used when none is saved, in CSS pixels. */
export const DEFAULT_LIST_WIDTH: number = 288;

/** Narrowest queue column, in CSS pixels; wins over the window-relative maximum. */
export const MIN_LIST_WIDTH: number = 220;

/** Widest queue column as a fraction of the window width. */
export const MAX_LIST_FRACTION: number = 0.4;

/**
 * Clamps a queue column width to the allowed range for a window.
 *
 * Always returns a finite width: an unusable value would invalidate the grid template and collapse
 * the layout to one column.
 *
 * @param width Requested width in CSS pixels; a non-finite value means `DEFAULT_LIST_WIDTH`.
 * @param windowWidth Window inner width in CSS pixels; a non-finite or non-positive value (window not
 *   measured yet) yields `DEFAULT_LIST_WIDTH`.
 * @returns A whole-pixel width of at least `MIN_LIST_WIDTH` and otherwise at most `MAX_LIST_FRACTION`
 *   of the window.
 */
export function clampListWidth(width: number, windowWidth: number): number {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return DEFAULT_LIST_WIDTH;
  if (!Number.isFinite(width)) width = DEFAULT_LIST_WIDTH;
  const max: number = Math.max(MIN_LIST_WIDTH, Math.floor(windowWidth * MAX_LIST_FRACTION));
  return Math.round(Math.min(Math.max(width, MIN_LIST_WIDTH), max));
}
