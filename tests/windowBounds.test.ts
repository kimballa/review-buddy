// Saved window bounds: reused when large enough and mostly on a connected display, discarded
// (falling back to the OS-placed default) when off-screen, mostly off-screen, too small,
// incomplete, or non-finite.

import { describe, expect, it } from "vitest";
import { restorableBounds } from "../src/shared/windowBounds";
import type { Rect } from "../src/shared/windowBounds";

const displays: Rect[] = [
  { x: 0, y: 25, width: 1920, height: 1055 },
  { x: 1920, y: 0, width: 1440, height: 900 },
];

describe("restorableBounds", () => {
  it("keeps bounds that fit on a display, rounded to whole pixels", () => {
    expect(restorableBounds({ x: 100.4, y: 80, width: 1200, height: 800.6 }, displays)).toEqual({
      x: 100,
      y: 80,
      width: 1200,
      height: 801,
    });
  });

  it("keeps a window that straddles two displays or is mostly visible", () => {
    expect(restorableBounds({ x: 1500, y: 50, width: 1000, height: 700 }, displays)).toBeDefined();
    expect(restorableBounds({ x: -300, y: 100, width: 1000, height: 700 }, displays)).toBeDefined();
  });

  it("discards bounds on a disconnected display or mostly off-screen", () => {
    expect(restorableBounds({ x: 4000, y: 100, width: 1000, height: 700 }, displays)).toBeUndefined();
    expect(restorableBounds({ x: -700, y: 100, width: 1000, height: 700 }, displays)).toBeUndefined();
  });

  it("discards sizes below the minimum", () => {
    expect(restorableBounds({ x: 0, y: 25, width: 800, height: 700 }, displays)).toBeUndefined();
    expect(restorableBounds({ x: 0, y: 25, width: 1000, height: 500 }, displays)).toBeUndefined();
  });

  it("discards incomplete or non-finite bounds", () => {
    expect(restorableBounds({ width: 1000, height: 700 }, displays)).toBeUndefined();
    expect(restorableBounds({ x: Number.NaN, y: 0, width: 1000, height: 700 }, displays)).toBeUndefined();
    expect(restorableBounds({ x: 0, y: 0, width: Infinity, height: 700 }, displays)).toBeUndefined();
  });
});
