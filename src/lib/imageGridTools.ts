import type { ImageEntry } from "../types/catalog";

export type ImageGridSortBy = "name" | "date" | "size" | "dimensions";
export type ImageGridSortDir = "asc" | "desc";

export interface IndexedImage {
  image: ImageEntry;
  originalIndex: number;
}

export interface ImageGridFilterSortOptions {
  sortBy: ImageGridSortBy;
  sortDir: ImageGridSortDir;
  gifOnly: boolean;
  bookmarkedOnly: boolean;
  bookmarkedPageIndices?: ReadonlySet<number>;
}

/**
 * Filters and sorts folder pages while preserving each page's `originalIndex`
 * so opening a page from a sorted/filtered grid always opens the true chapter page (SHI-161).
 */
export function filterAndSortImages(
  images: readonly ImageEntry[],
  options: ImageGridFilterSortOptions,
): IndexedImage[] {
  const result: IndexedImage[] = [];
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    if (options.gifOnly && !image.isAnimatedGif) {
      continue;
    }
    if (
      options.bookmarkedOnly &&
      !(options.bookmarkedPageIndices?.has(i) ?? false)
    ) {
      continue;
    }
    result.push({ image, originalIndex: i });
  }

  if (options.sortBy === "name") {
    if (options.sortDir === "desc") {
      result.reverse();
    }
    return result;
  }

  const dir = options.sortDir === "asc" ? 1 : -1;
  result.sort((a, b) => {
    let cmp = 0;
    if (options.sortBy === "date") {
      cmp = a.image.modifiedMs - b.image.modifiedMs;
    } else if (options.sortBy === "size") {
      cmp = a.image.sizeBytes - b.image.sizeBytes;
    } else if (options.sortBy === "dimensions") {
      const areaA = (a.image.width ?? 0) * (a.image.height ?? 0);
      const areaB = (b.image.width ?? 0) * (b.image.height ?? 0);
      cmp = areaA - areaB;
    }
    if (cmp !== 0) {
      return cmp * dir;
    }
    return a.originalIndex - b.originalIndex;
  });
  return result;
}

export interface ScrollbarMarker {
  displayedIndex: number;
  originalIndex: number;
  percent: number;
  kind: "bookmark" | "resume";
}

/**
 * Computes vertical percentage positions along the scrollbar track for bookmarked
 * pages and the reading resume position (SHI-161).
 */
export function computeScrollbarMarkers(
  displayedImages: readonly IndexedImage[],
  bookmarkedPageIndices?: ReadonlySet<number>,
  resumePageIndex?: number | null,
): ScrollbarMarker[] {
  const total = displayedImages.length;
  if (total === 0) {
    return [];
  }
  const denom = Math.max(1, total - 1);
  const markers: ScrollbarMarker[] = [];

  for (let i = 0; i < total; i += 1) {
    const orig = displayedImages[i].originalIndex;
    const percent = total === 1 ? 50 : (i / denom) * 100;
    if (bookmarkedPageIndices?.has(orig)) {
      markers.push({
        displayedIndex: i,
        originalIndex: orig,
        percent,
        kind: "bookmark",
      });
    }
    if (resumePageIndex !== null && resumePageIndex !== undefined && orig === resumePageIndex) {
      markers.push({
        displayedIndex: i,
        originalIndex: orig,
        percent,
        kind: "resume",
      });
    }
  }
  return markers;
}
