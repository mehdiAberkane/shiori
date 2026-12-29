import type { ThumbnailSize } from "../services/backend";
import type { FolderViewMode } from "../types/catalog";

export const MIN_THUMB_SCALE = 0.6;
export const MAX_THUMB_SCALE = 1.8;
export const DEFAULT_THUMB_SCALE = 1.0;
export const THUMB_SCALE_WHEEL_STEP = 0.08;

export type ThumbnailScaleModeKey = FolderViewMode | "images";

const STORAGE_KEY = "shiori:thumbnail-scales:v1";

export function clampThumbnailScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return DEFAULT_THUMB_SCALE;
  }
  const clamped = Math.max(MIN_THUMB_SCALE, Math.min(MAX_THUMB_SCALE, scale));
  return Math.round(clamped * 100) / 100;
}

export function stepThumbnailScaleFromWheel(
  currentScale: number,
  deltaY: number,
): number {
  if (deltaY === 0) {
    return clampThumbnailScale(currentScale);
  }
  const direction = deltaY < 0 ? 1 : -1;
  return clampThumbnailScale(currentScale + direction * THUMB_SCALE_WHEEL_STEP);
}

/**
 * Selects the optimal backend thumbnail tier (`compact` 96px / `medium` 256px / `grid` 512px)
 * from the rendered CSS card width and screen devicePixelRatio (SHI-159).
 */
export function selectThumbnailTierForCard(
  cardWidthCssPx: number,
  devicePixelRatio = 1,
): ThumbnailSize {
  const safeDpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const physicalPx = Math.max(1, cardWidthCssPx) * safeDpr;
  if (physicalPx <= 128) {
    return "compact";
  }
  if (physicalPx <= 280) {
    return "medium";
  }
  return "grid";
}

export function scaleCardMetrics<
  T extends { minCardWidth: number; rowHeight: number; gap: number },
>(base: T, scale: number): T {
  const safeScale = clampThumbnailScale(scale);
  if (safeScale === 1) {
    return base;
  }
  return {
    ...base,
    minCardWidth: Math.max(84, Math.round(base.minCardWidth * safeScale)),
    rowHeight: Math.max(120, Math.round(base.rowHeight * safeScale)),
    gap: Math.max(6, Math.round(base.gap * safeScale)),
  };
}

export function loadThumbnailScales(): Partial<
  Record<ThumbnailScaleModeKey, number>
> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<ThumbnailScaleModeKey, number>> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k as ThumbnailScaleModeKey] = clampThumbnailScale(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveThumbnailScale(
  mode: ThumbnailScaleModeKey,
  scale: number,
): Partial<Record<ThumbnailScaleModeKey, number>> {
  const next = {
    ...loadThumbnailScales(),
    [mode]: clampThumbnailScale(scale),
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage unavailability
  }
  return next;
}
