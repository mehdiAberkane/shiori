import { describe, expect, it } from "vitest";
import {
  buildDoublePageSpreads,
  computeWebtoonLayout,
  computeWebtoonVisibleRange,
  findSpreadIndexForPage,
  isLandscapeSpread,
  orderSpreadForDisplay,
} from "./readingModes";

describe("double-page spread engine", () => {
  const portrait = { width: 800, height: 1200 };
  const wideSpread = { width: 1800, height: 1200 };

  it("isolates cover page and keeps panoramic spreads solo", () => {
    // 0: cover, 1-2: pair, 3: solo before wide, 4: wide, 5-6: pair
    const pages = [
      portrait,
      portrait,
      portrait,
      portrait,
      wideSpread,
      portrait,
      portrait,
    ];

    const withCover = buildDoublePageSpreads(pages, { isolateCover: true });
    expect(withCover).toEqual([
      { indices: [0], isWide: false, isCover: true },
      { indices: [1, 2], isWide: false, isCover: false },
      { indices: [3], isWide: false, isCover: false },
      { indices: [4], isWide: true, isCover: false },
      { indices: [5, 6], isWide: false, isCover: false },
    ]);

    expect(findSpreadIndexForPage(withCover, 2)).toBe(1);
    expect(findSpreadIndexForPage(withCover, 4)).toBe(3);
    expect(findSpreadIndexForPage(withCover, 6)).toBe(4);
  });

  it("pairs from page 0 when isolateCover is false and respects RTL/LTR visual order", () => {
    const pages = [portrait, portrait, portrait, portrait];
    const withoutCover = buildDoublePageSpreads(pages, { isolateCover: false });
    expect(withoutCover.map((s) => s.indices)).toEqual([
      [0, 1],
      [2, 3],
    ]);

    expect(orderSpreadForDisplay([1, 2], "ltr")).toEqual([1, 2]);
    expect(orderSpreadForDisplay([1, 2], "rtl")).toEqual([2, 1]);
    expect(orderSpreadForDisplay([0], "rtl")).toEqual([0]);
    expect(isLandscapeSpread(wideSpread)).toBe(true);
    expect(isLandscapeSpread({ width: null, height: null })).toBe(false);
  });
});

describe("webtoon variable-height virtualization", () => {
  it("computes offsets and O(log N) visible slice on 2000 variable-height pages", () => {
    const pages = Array.from({ length: 2000 }, (_, idx) => ({
      width: 800,
      height: idx % 5 === 0 ? 2400 : 1200,
    }));

    const layout = computeWebtoonLayout(pages, 800);
    expect(layout.heights[0]).toBe(2400);
    expect(layout.heights[1]).toBe(1200);
    expect(layout.offsets[1]).toBe(2400);
    expect(layout.offsets[2]).toBe(3600);

    const midOffset = layout.offsets[1000];
    const range = computeWebtoonVisibleRange(layout, midOffset, 800, 1000);
    expect(range.activeIndex).toBe(1000);
    expect(range.startIndex).toBeLessThanOrEqual(1000);
    expect(range.endIndex).toBeGreaterThan(1000);
    // Only a handful of pages around the viewport should be mounted
    expect(range.endIndex - range.startIndex).toBeLessThan(12);
  });
});
