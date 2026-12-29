import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clampThumbnailScale,
  loadThumbnailScales,
  saveThumbnailScale,
  scaleCardMetrics,
  selectThumbnailTierForCard,
  stepThumbnailScaleFromWheel,
} from "../lib/thumbnailScale";
import type { ImageEntry } from "../types/catalog";
import { VirtualizedImageGrid } from "./VirtualizedImageGrid";

const SAMPLE_PAGES: ImageEntry[] = [
  {
    id: "ts_1",
    name: "001.jpg",
    extension: "jpg",
    sizeBytes: 120_000,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
];

describe("Continuous thumbnail sizing (Ctrl+wheel) and DPR tier selection (SHI-159)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("clamps scale, steps on wheel, persists per view mode, and picks DPR-aware thumbnail tiers", () => {
    expect(clampThumbnailScale(0.2)).toBe(0.6);
    expect(clampThumbnailScale(3.0)).toBe(1.8);
    expect(stepThumbnailScaleFromWheel(1.0, -100)).toBe(1.08);
    expect(stepThumbnailScaleFromWheel(1.0, 100)).toBe(0.92);

    // DPR-aware tier selection: compact (96px), medium (256px), grid (512px)
    expect(selectThumbnailTierForCard(100, 1)).toBe("compact");
    expect(selectThumbnailTierForCard(180, 1)).toBe("medium");
    expect(selectThumbnailTierForCard(180, 2)).toBe("grid"); // 360 physical px -> grid tier

    // Per-mode persistence
    saveThumbnailScale("grid-md", 1.35);
    saveThumbnailScale("images", 0.85);
    expect(loadThumbnailScales()).toEqual({
      "grid-md": 1.35,
      images: 0.85,
    });

    const scaled = scaleCardMetrics(
      { minCardWidth: 150, rowHeight: 250, gap: 12 },
      1.2,
    );
    expect(scaled).toEqual({ minCardWidth: 180, rowHeight: 300, gap: 14 });
  });

  it("responds to Ctrl+wheel on VirtualizedImageGrid to adjust thumbnail scale continuously", () => {
    const onScaleChange = vi.fn();
    render(
      <VirtualizedImageGrid
        images={SAMPLE_PAGES}
        thumbnailScale={1.0}
        onThumbnailScaleChange={onScaleChange}
        onOpenPage={vi.fn()}
      />,
    );

    const grid = screen.getByTestId("virtualized-image-grid");
    const wrapper = grid.parentElement!;

    // Plain wheel does NOT trigger scale change
    fireEvent.wheel(wrapper, { deltaY: -100, ctrlKey: false });
    expect(onScaleChange).not.toHaveBeenCalled();

    // Ctrl+wheel up zooms thumbnails in
    fireEvent.wheel(wrapper, { deltaY: -100, ctrlKey: true });
    expect(onScaleChange).toHaveBeenCalledWith(1.08);

    // Ctrl+wheel down zooms thumbnails out
    fireEvent.wheel(wrapper, { deltaY: 100, ctrlKey: true });
    expect(onScaleChange).toHaveBeenCalledWith(0.92);
  });
});
