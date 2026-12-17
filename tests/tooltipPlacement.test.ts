// Tooltip placement: centered below the anchor by default, flipped above near the bottom edge, and
// shifted sideways so it never runs past the left or right edge of the window.

import { describe, expect, it } from "vitest";
import { placeTooltip } from "../src/shared/tooltipPlacement";

const anchor = { left: 500, top: 100, width: 40, height: 20 };

describe("placeTooltip", () => {
  it("centers the tooltip below its anchor", () => {
    expect(placeTooltip(anchor, 100, 30, 1200, 800)).toEqual({ left: 470, top: 126, side: "below" });
  });

  it("flips above when there is no room below", () => {
    expect(placeTooltip({ ...anchor, top: 770 }, 100, 30, 1200, 800)).toEqual({
      left: 470,
      top: 734,
      side: "above",
    });
  });

  it("keeps the tooltip inside the left and right edges", () => {
    expect(placeTooltip({ ...anchor, left: 0 }, 200, 30, 1200, 800).left).toBe(6);
    expect(placeTooltip({ ...anchor, left: 1180 }, 200, 30, 1200, 800).left).toBe(994);
  });
});
