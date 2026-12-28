import type { ReadingDirection, ReadingMode } from "./readingModes";

export type ClickZoneAction = "prev" | "next" | "toggle-chrome" | "none";

export interface ResolveClickZoneInput {
  clientX: number;
  rectLeft: number;
  rectWidth: number;
  zoneWidthPercent: number;
  readingMode: ReadingMode;
  readingDirection: ReadingDirection;
  isZoomed: boolean;
  enabled: boolean;
}

export const MIN_CLICK_ZONE_WIDTH_PERCENT = 10;
export const MAX_CLICK_ZONE_WIDTH_PERCENT = 45;
export const DEFAULT_CLICK_ZONE_WIDTH_PERCENT = 30;

/**
 * Resolves which viewer action a single left-click on the image stage should perform (SHI-123):
 * - Left/right edges turn pages (inverted in manga RTL direction) when not zoomed and not in Webtoon mode.
 * - Center zone toggles header/footer bars visibility.
 * - In Webtoon mode or while zoomed in, edge zones are disabled so panning/scrolling is never hijacked.
 */
export function resolveClickZoneAction({
  clientX,
  rectLeft,
  rectWidth,
  zoneWidthPercent,
  readingMode,
  readingDirection,
  isZoomed,
  enabled,
}: ResolveClickZoneInput): ClickZoneAction {
  if (!enabled || rectWidth <= 0) {
    return "none";
  }

  const ratio = (clientX - rectLeft) / rectWidth;
  if (ratio < 0 || ratio > 1) {
    return "none";
  }

  const clampedPct = Math.min(
    MAX_CLICK_ZONE_WIDTH_PERCENT,
    Math.max(MIN_CLICK_ZONE_WIDTH_PERCENT, zoneWidthPercent),
  );
  const edge = clampedPct / 100;

  if (readingMode === "webtoon" || isZoomed) {
    return ratio >= edge && ratio <= 1 - edge ? "toggle-chrome" : "none";
  }

  if (ratio < edge) {
    return readingDirection === "rtl" ? "next" : "prev";
  }
  if (ratio > 1 - edge) {
    return readingDirection === "rtl" ? "prev" : "next";
  }
  return "toggle-chrome";
}
