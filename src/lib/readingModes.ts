import type { ImageEntry } from "../types/catalog";

export type ReadingMode = "single" | "double" | "webtoon";
export type ReadingDirection = "ltr" | "rtl";

export interface PageSpread {
  indices: number[];
  isWide: boolean;
  isCover: boolean;
}

export interface WebtoonLayout {
  heights: number[];
  offsets: number[];
  totalHeight: number;
}

export interface WebtoonVisibleRange {
  startIndex: number;
  endIndex: number;
  activeIndex: number;
}

const LANDSCAPE_RATIO_THRESHOLD = 1.15;
const DEFAULT_FALLBACK_ASPECT_RATIO = 1.45;

export function isLandscapeSpread(
  image: Pick<ImageEntry, "width" | "height">,
): boolean {
  if (!image.width || !image.height) {
    return false;
  }
  return image.width > image.height * LANDSCAPE_RATIO_THRESHOLD;
}

/**
 * Groups chapter pages into double-page spreads while isolating the first cover
 * page (when enabled) and keeping wide/panoramic double-page spreads solo.
 */
export function buildDoublePageSpreads(
  images: ReadonlyArray<Pick<ImageEntry, "width" | "height">>,
  options: { isolateCover: boolean },
): PageSpread[] {
  const spreads: PageSpread[] = [];
  let cursor = 0;

  while (cursor < images.length) {
    const current = images[cursor];
    const currentWide = isLandscapeSpread(current);

    if (cursor === 0 && options.isolateCover) {
      spreads.push({
        indices: [0],
        isWide: currentWide,
        isCover: true,
      });
      cursor += 1;
      continue;
    }

    if (currentWide) {
      spreads.push({
        indices: [cursor],
        isWide: true,
        isCover: false,
      });
      cursor += 1;
      continue;
    }

    const next = images[cursor + 1];
    if (!next || isLandscapeSpread(next)) {
      spreads.push({
        indices: [cursor],
        isWide: false,
        isCover: false,
      });
      cursor += 1;
      continue;
    }

    spreads.push({
      indices: [cursor, cursor + 1],
      isWide: false,
      isCover: false,
    });
    cursor += 2;
  }

  return spreads;
}

/**
 * Orders page indices left-to-right on screen according to reading direction:
 * - LTR (comics): `[first, second]`
 * - RTL (manga): `[second, first]` so the first page sits on the right side
 */
export function orderSpreadForDisplay(
  indices: readonly number[],
  direction: ReadingDirection,
): number[] {
  if (indices.length <= 1 || direction === "ltr") {
    return [...indices];
  }
  return [...indices].reverse();
}

export function findSpreadIndexForPage(
  spreads: readonly PageSpread[],
  pageIndex: number,
): number {
  const found = spreads.findIndex((spread) => spread.indices.includes(pageIndex));
  return found === -1 ? 0 : found;
}

/**
 * Computes exact vertical offsets for variable-height pages in Webtoon mode
 * using header dimensions before any image pixels are decoded.
 */
export function computeWebtoonLayout(
  images: ReadonlyArray<Pick<ImageEntry, "width" | "height">>,
  columnWidth: number,
  fallbackAspectRatio = DEFAULT_FALLBACK_ASPECT_RATIO,
): WebtoonLayout {
  const safeWidth = Math.max(240, columnWidth);
  const heights: number[] = new Array(images.length);
  const offsets: number[] = new Array(images.length);
  let y = 0;

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const ratio =
      img.width && img.height && img.width > 0
        ? img.height / img.width
        : fallbackAspectRatio;
    const h = Math.max(60, Math.round(safeWidth * ratio));
    heights[i] = h;
    offsets[i] = y;
    y += h;
  }

  return { heights, offsets, totalHeight: y };
}

function lowerBoundOffset(layout: WebtoonLayout, targetY: number): number {
  let lo = 0;
  let hi = layout.offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const bottom = layout.offsets[mid] + layout.heights[mid];
    if (bottom <= targetY) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return Math.min(lo, Math.max(0, layout.offsets.length - 1));
}

function upperBoundOffset(layout: WebtoonLayout, targetY: number): number {
  let lo = 0;
  let hi = layout.offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (layout.offsets[mid] < targetY) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Finds the visible page slice `[startIndex, endIndex)` and currently focused
 * page `activeIndex` in O(log N) time for chapters of thousands of images.
 */
export function computeWebtoonVisibleRange(
  layout: WebtoonLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanPx = 1200,
): WebtoonVisibleRange {
  const count = layout.heights.length;
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, activeIndex: 0 };
  }

  const safeScroll = Math.max(0, scrollTop);
  const safeViewport = Math.max(200, viewportHeight);
  const minY = Math.max(0, safeScroll - overscanPx);
  const maxY = safeScroll + safeViewport + overscanPx;

  const startIndex = lowerBoundOffset(layout, minY);
  const endIndex = Math.min(count, Math.max(startIndex + 1, upperBoundOffset(layout, maxY)));
  const activeIndex = lowerBoundOffset(layout, safeScroll + safeViewport * 0.25);

  return { startIndex, endIndex, activeIndex };
}
