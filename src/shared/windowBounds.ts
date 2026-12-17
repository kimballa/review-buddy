// Size limits for the app window and validation of a saved window rectangle against the displays.

/** Window width used when no usable size is saved, in pixels. */
export const DEFAULT_WINDOW_WIDTH: number = 1320;

/** Window height used when no usable size is saved, in pixels. */
export const DEFAULT_WINDOW_HEIGHT: number = 860;

/** Narrowest window, in pixels; smaller saved widths are discarded. */
export const MIN_WINDOW_WIDTH: number = 900;

/** Shortest window, in pixels; smaller saved heights are discarded. */
export const MIN_WINDOW_HEIGHT: number = 600;

/** Fraction of the window's area that must lie on connected displays for saved bounds to be reused. */
export const MIN_VISIBLE_FRACTION: number = 0.5;

/** A screen rectangle in pixels, with its origin at the top-left. */
export interface Rect {
  /** Left edge. */
  x: number;
  /** Top edge. */
  y: number;
  /** Width; positive. */
  width: number;
  /** Height; positive. */
  height: number;
}

/** Window position and size as read from the config; any field may be missing. */
export type SavedBounds = Partial<Rect>;

function overlap(a: Rect, b: Rect): number {
  const width: number = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height: number = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Returns the saved window rectangle when it can be reused on the current displays.
 *
 * @param saved Saved position and size; missing or non-finite fields make it unusable.
 * @param workAreas Work areas of the connected displays (which do not overlap one another).
 * @returns Whole-pixel bounds when the size is at least `MIN_WINDOW_WIDTH` x `MIN_WINDOW_HEIGHT` and
 *   at least `MIN_VISIBLE_FRACTION` of the window lies on the displays; otherwise `undefined`, meaning
 *   the default size placed by the OS.
 */
export function restorableBounds(saved: SavedBounds, workAreas: readonly Rect[]): Rect | undefined {
  const { x, y, width, height } = saved;
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  if (![x, y, width, height].every(Number.isFinite)) return undefined;
  const bounds: Rect = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
  if (bounds.width < MIN_WINDOW_WIDTH || bounds.height < MIN_WINDOW_HEIGHT) return undefined;
  const visible: number = workAreas.reduce((sum: number, area: Rect) => sum + overlap(bounds, area), 0);
  return visible >= MIN_VISIBLE_FRACTION * bounds.width * bounds.height ? bounds : undefined;
}
