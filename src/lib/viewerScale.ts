import type { CSSProperties } from "react";
import { selectViewWidthTier } from "../services/backend";
import type { ImageScalingFilter } from "../types/catalog";
import type { ReadingMode } from "./readingModes";
import type { FitMode } from "./viewerKeys";

export interface DisplayDimensionHint {
  width?: number | null;
  height?: number | null;
}

export interface ServedImageTierInfo {
  kind: "original" | "variant";
  tierWidthPx: number | null;
  reason: "actual" | "gif" | "fits-tier" | "downscaled";
}

export function scalingFilterToCssImageRendering(
  filter: ImageScalingFilter,
): CSSProperties["imageRendering"] {
  switch (filter) {
    case "crisp":
      return "crisp-edges";
    case "pixelated":
      return "pixelated";
    case "smooth":
    default:
      return "auto";
  }
}

export function formatImageFileSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return "0 o";
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} o`;
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1).replace(".", ",")} Ko`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(2).replace(".", ",")} Mo`;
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

/**
 * Determines whether the viewer is serving the original file or a resized `/view`
 * tier for the given image and viewport state (SHI-162).
 */
export function describeServedImageTier(
  entry: DisplayDimensionHint & { isAnimatedGif?: boolean },
  fitMode: FitMode,
  readingMode: ReadingMode,
  viewportCssWidth: number,
  viewportCssHeight: number,
  devicePixelRatio: number,
): ServedImageTierInfo {
  if (entry.isAnimatedGif) {
    return { kind: "original", tierWidthPx: null, reason: "gif" };
  }
  if (fitMode === "actual") {
    return { kind: "original", tierWidthPx: null, reason: "actual" };
  }
  const targetWidth = computeTargetDisplayWidth(
    entry,
    fitMode,
    readingMode,
    viewportCssWidth,
    viewportCssHeight,
    devicePixelRatio,
  );
  const tierWidthPx = selectViewWidthTier(targetWidth);
  const imgW = entry.width ?? 0;
  if (imgW > 0 && imgW <= tierWidthPx) {
    return { kind: "original", tierWidthPx, reason: "fits-tier" };
  }
  return { kind: "variant", tierWidthPx, reason: "downscaled" };
}
