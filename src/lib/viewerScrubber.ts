/**
 * Pure helpers for the ImageViewer page scrubber hover preview (SHI-124).
 */

export interface ScrubberPreviewPosition {
  pageIndex: number;
  percent: number;
}

/**
 * Computes the 0-based page index targeted by a horizontal pointer coordinate
 * over the scrubber track.
 */
export function computeScrubberPageIndex(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  totalPages: number,
): number {
  if (totalPages <= 1 || rectWidth <= 0) {
    return 0;
  }
  const rawRatio = (clientX - rectLeft) / rectWidth;
  const ratio = Math.min(1, Math.max(0, rawRatio));
  return Math.round(ratio * (totalPages - 1));
}

/**
 * Computes a horizontal percentage (clamped inside [8, 92]) so the floating
 * thumbnail tooltip never overflows the left or right edge of the viewport.
 */
export function computeScrubberPreviewPercent(
  pageIndex: number,
  totalPages: number,
): number {
  if (totalPages <= 1) {
    return 50;
  }
  const clampedIndex = Math.min(totalPages - 1, Math.max(0, pageIndex));
  const rawPct = (clampedIndex / (totalPages - 1)) * 100;
  return Math.min(92, Math.max(8, rawPct));
}
