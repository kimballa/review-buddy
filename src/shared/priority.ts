// Orders issues by their priority labels.

/**
 * Compares two priority labels such as `P0` and `P10`, numerically and ignoring case.
 *
 * @param a First label; undefined when the issue has none.
 * @param b Second label.
 * @param direction `asc` puts P0 first. A missing priority sorts last either way.
 * @returns A negative, zero, or positive number, as for `Array.prototype.sort`.
 */
export function comparePriority(
  a: string | undefined,
  b: string | undefined,
  direction: "asc" | "desc" = "asc",
): number {
  if (!a || !b) return Number(!!b) - Number(!!a);
  return (direction === "asc" ? 1 : -1) * a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}
