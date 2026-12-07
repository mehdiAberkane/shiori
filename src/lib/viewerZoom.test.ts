import { describe, expect, it } from "vitest";
import {
  DEFAULT_ZOOM_STATE,
  MAX_ZOOM,
  MIN_ZOOM,
  clampPan,
  computeGifFrameDelayMs,
  computeNextSlideshowPage,
  panByDelta,
  stepGifFrame,
  zoomAtPoint,
} from "./viewerZoom";

describe("viewerZoom helpers (SHI-8)", () => {
  it("clamps zoom scale and keeps pointer position anchored when zooming", () => {
    const zoomed = zoomAtPoint(DEFAULT_ZOOM_STATE, 2, 700, 400, 1000, 800);
    expect(zoomed.scale).toBe(2);
    // Pointer was 200px right of center (500): at 2x scale, panning shifts -200px so point stays under cursor
    expect(zoomed.x).toBe(-200);
    expect(zoomed.y).toBe(0);

    // Clamps above MAX_ZOOM
    const maxZoomed = zoomAtPoint(zoomed, 20, 500, 400, 1000, 800);
    expect(maxZoomed.scale).toBe(MAX_ZOOM);

    // Resets pan to (0, 0) when zooming back to 1x
    const reset = zoomAtPoint(zoomed, 0.5, 700, 400, 1000, 800);
    expect(reset).toEqual({ scale: MIN_ZOOM, x: 0, y: 0 });
  });

  it("clamps pan strictly within viewport bounds", () => {
    const state = { scale: 2, x: 0, y: 0 };
    // At 2x on 1000x800, max pan is +/-500 horizontally and +/-400 vertically
    expect(panByDelta(state, 9999, -9999, 1000, 800)).toEqual({
      scale: 2,
      x: 500,
      y: -400,
    });
    expect(clampPan(100, 100, 1, 1000, 800)).toEqual({ x: 0, y: 0 });
  });

  it("steps GIF frames with wrap-around and scales delays by playback speed", () => {
    expect(stepGifFrame(0, 5, -1)).toBe(4);
    expect(stepGifFrame(4, 5, 1)).toBe(0);
    expect(stepGifFrame(2, 5, 1)).toBe(3);
    expect(stepGifFrame(0, 0, 1)).toBe(0);

    expect(computeGifFrameDelayMs(100, 2)).toBe(50);
    expect(computeGifFrameDelayMs(100, 0.5)).toBe(200);
    expect(computeGifFrameDelayMs(10, 2)).toBe(50);
  });

  it("advances slideshow pages and stops cleanly on the last page", () => {
    expect(computeNextSlideshowPage(0, 3)).toBe(1);
    expect(computeNextSlideshowPage(1, 3)).toBe(2);
    expect(computeNextSlideshowPage(2, 3)).toBeNull();
    expect(computeNextSlideshowPage(0, 0)).toBeNull();
  });
});
