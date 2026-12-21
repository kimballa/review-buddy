// Queue column width clamping: the 220px minimum, the 40%-of-window maximum, the minimum winning in
// windows too narrow for both, and unusable inputs (a missing saved width or an unmeasured window)
// falling back to the default instead of producing NaN.

import { describe, expect, it } from "vitest";
import { DEFAULT_LIST_WIDTH, clampListWidth } from "../src/shared/layout";

describe("clampListWidth", () => {
  it("keeps widths inside the range and rounds to whole pixels", () => {
    expect(clampListWidth(300.4, 1200)).toBe(300);
  });

  it("raises narrow widths to the minimum", () => {
    expect(clampListWidth(100, 1200)).toBe(226);
  });

  it("caps wide widths at 40% of the window", () => {
    expect(clampListWidth(900, 1200)).toBe(480);
  });

  it("uses the minimum when 40% of the window is smaller than it", () => {
    expect(clampListWidth(400, 500)).toBe(226);
  });

  it("falls back to the default for a missing width or an unmeasured window", () => {
    // A snapshot from a main process that predates list_width carries no width at all.
    expect(clampListWidth(undefined as unknown as number, 1200)).toBe(DEFAULT_LIST_WIDTH);
    expect(clampListWidth(Number.NaN, 1200)).toBe(DEFAULT_LIST_WIDTH);
    expect(clampListWidth(300, 0)).toBe(DEFAULT_LIST_WIDTH);
    expect(clampListWidth(300, Number.NaN)).toBe(DEFAULT_LIST_WIDTH);
  });
});
