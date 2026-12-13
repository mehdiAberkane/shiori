import type { ReadingMode } from "./readingModes";
import type { FitMode } from "./viewerKeys";

export interface DisplayDimensionHint {
  width?: number | null;
  height?: number | null;
}

/**
 * Computes the actual rendered image width in physical pixels for the active
 * `fitMode`, `readingMode`, and viewport size (SHI-55).
 *
 * - `fit-width` / `webtoon`: uses the full available column width.
 * - `fit-height` / `fit-page`: when image dimensions are known, clamps width by
 *   `viewportHeight * (imgWidth / imgHeight)` so tall portrait manga pages on wide
 *   monitors request the exact tier needed (e.g. 1280px instead of 1920px).
 */
export function computeTargetDisplayWidth(
  entry: DisplayDimensionHint,
  fitMode: FitMode,
  readingMode: ReadingMode,
  viewportCssWidth: number,
  viewportCssHeight: number,
  devicePixelRatio: number,
): number {
  const safeWidth = viewportCssWidth > 0 ? viewportCssWidth : 1920;
  const safeHeight = viewportCssHeight > 0 ? viewportCssHeight : 1080;
  const safeDpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const divisor = readingMode === "double" ? 2 : 1;

  const maxPhysicalWidth = Math.round((safeWidth * safeDpr) / divisor);
  if (
    readingMode === "webtoon" ||
    fitMode === "width" ||
    fitMode === "actual"
  ) {
    return Math.max(1, maxPhysicalWidth);
  }

  const imgW = entry.width ?? 0;
  const imgH = entry.height ?? 0;
  if (imgW <= 0 || imgH <= 0) {
    return Math.max(1, maxPhysicalWidth);
  }

  const heightBoundedPhysicalWidth = Math.round(
    safeHeight * safeDpr * (imgW / imgH),
  );
  if (fitMode === "height") {
    return Math.max(1, heightBoundedPhysicalWidth);
  }
  // `contain`: bounded by both available width and available height
  return Math.max(1, Math.min(maxPhysicalWidth, heightBoundedPhysicalWidth));
}
