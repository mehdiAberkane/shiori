export interface ZoomPanState {
  scale: number;
  x: number;
  y: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
export const LOUPE_ZOOM = 2.5;

export const DEFAULT_ZOOM_STATE: ZoomPanState = {
  scale: 1,
  x: 0,
  y: 0,
};

export const GIF_SPEED_OPTIONS = [0.25, 0.5, 1, 1.5, 2] as const;
export type GifPlaybackSpeed = (typeof GIF_SPEED_OPTIONS)[number];

export const SLIDESHOW_INTERVALS_MS = [1500, 3000, 5000, 8000, 12000] as const;
export type SlideshowIntervalMs = (typeof SLIDESHOW_INTERVALS_MS)[number];

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(scale * 100) / 100));
}

export function clampPan(
  x: number,
  y: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  if (scale <= MIN_ZOOM) {
    return { x: 0, y: 0 };
  }
  const maxX = Math.max(0, ((scale - 1) * Math.max(0, viewportWidth)) / 2);
  const maxY = Math.max(0, ((scale - 1) * Math.max(0, viewportHeight)) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

/**
 * Computes a new zoom/pan state keeping the point under `(pointerX, pointerY)`
 * anchored in place within a viewport of `(viewportWidth, viewportHeight)`.
 */
export function zoomAtPoint(
  state: ZoomPanState,
  targetScale: number,
  pointerX: number,
  pointerY: number,
  viewportWidth: number,
  viewportHeight: number,
): ZoomPanState {
  const nextScale = clampScale(targetScale);
  if (nextScale <= MIN_ZOOM) {
    return { scale: MIN_ZOOM, x: 0, y: 0 };
  }
  const cx = viewportWidth / 2;
  const cy = viewportHeight / 2;
  const offsetX = pointerX - cx;
  const offsetY = pointerY - cy;
  const ratio = nextScale / state.scale;
  const rawX = offsetX - (offsetX - state.x) * ratio;
  const rawY = offsetY - (offsetY - state.y) * ratio;
  const clamped = clampPan(rawX, rawY, nextScale, viewportWidth, viewportHeight);
  return {
    scale: nextScale,
    x: Math.round(clamped.x * 100) / 100,
    y: Math.round(clamped.y * 100) / 100,
  };
}

export function panByDelta(
  state: ZoomPanState,
  dx: number,
  dy: number,
  viewportWidth: number,
  viewportHeight: number,
): ZoomPanState {
  if (state.scale <= MIN_ZOOM) {
    return DEFAULT_ZOOM_STATE;
  }
  const clamped = clampPan(
    state.x + dx,
    state.y + dy,
    state.scale,
    viewportWidth,
    viewportHeight,
  );
  return {
    scale: state.scale,
    x: Math.round(clamped.x * 100) / 100,
    y: Math.round(clamped.y * 100) / 100,
  };
}

export function stepGifFrame(
  currentFrame: number,
  totalFrames: number,
  delta: -1 | 1,
): number {
  if (totalFrames <= 0) return 0;
  return ((currentFrame + delta) % totalFrames + totalFrames) % totalFrames;
}

export function computeGifFrameDelayMs(
  baseDelayMs: number,
  speed: GifPlaybackSpeed,
): number {
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs >= 20 ? baseDelayMs : 100;
  return Math.max(16, Math.round(safeBase / speed));
}

export function computeNextSlideshowPage(
  currentIndex: number,
  totalPages: number,
): number | null {
  if (totalPages <= 0 || currentIndex + 1 >= totalPages) {
    return null;
  }
  return currentIndex + 1;
}
