import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeScrubberPageIndex,
  computeScrubberPreviewPercent,
} from "../lib/viewerScrubber";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";

const SAMPLE_IMAGES: ImageEntry[] = Array.from({ length: 10 }, (_, idx) => ({
  id: `img_${idx + 1}`,
  name: `page_${String(idx + 1).padStart(3, "0")}.png`,
  extension: "png",
  sizeBytes: 120_000,
  modifiedMs: 1_760_000_000_000,
  isAnimatedGif: false,
  width: 800,
  height: 1200,
}));

describe("Viewer scrubber helpers (SHI-124)", () => {
  it("maps horizontal pointer position to 0-based page index and clamps out-of-bounds", () => {
    expect(computeScrubberPageIndex(100, 100, 200, 10)).toBe(0);
    expect(computeScrubberPageIndex(200, 100, 200, 10)).toBe(5);
    expect(computeScrubberPageIndex(300, 100, 200, 10)).toBe(9);
    expect(computeScrubberPageIndex(50, 100, 200, 10)).toBe(0);
    expect(computeScrubberPageIndex(450, 100, 200, 10)).toBe(9);
    expect(computeScrubberPageIndex(150, 100, 0, 10)).toBe(0);
    expect(computeScrubberPageIndex(150, 100, 200, 1)).toBe(0);
  });

  it("clamps preview tooltip percentage inside [8, 92]", () => {
    expect(computeScrubberPreviewPercent(0, 10)).toBe(8);
    expect(computeScrubberPreviewPercent(9, 10)).toBe(92);
    expect(computeScrubberPreviewPercent(4, 9)).toBe(50);
    expect(computeScrubberPreviewPercent(0, 1)).toBe(50);
  });
});

describe("ImageViewer scrubber hover preview & thumbnail strip (SHI-124)", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows cached thumbnail and page number on scrubber hover and updates while dragging", () => {
    const onPageChange = vi.fn();
    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={SAMPLE_IMAGES}
        initialIndex={0}
        onClose={vi.fn()}
        onPageChange={onPageChange}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Aller à la page" });
    const track = slider.parentElement!;
    vi.spyOn(track, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 500,
      right: 500,
      bottom: 520,
      width: 400,
      height: 20,
      x: 100,
      y: 500,
      toJSON: () => ({}),
    });

    // Initially no hover preview
    expect(screen.queryByTestId("scrubber-page-preview")).toBeNull();

    // Hover halfway along the slider -> page 6 (index 5)
    fireEvent.mouseMove(track, { clientX: 300 });
    const preview = screen.getByTestId("scrubber-page-preview");
    expect(preview.textContent).toContain("Page 6 / 10");
    expect(preview.textContent).toContain("page_006.png");
    const img = within(preview).getByRole("img", { name: "Aperçu page 6" });
    expect(img.getAttribute("src")).toBeTruthy();

    // Dragging the slider updates the preview and navigates
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "8" } });
    expect(
      screen.getByTestId("scrubber-page-preview").textContent,
    ).toContain("Page 8 / 10");
    expect(onPageChange).toHaveBeenCalledWith(7, 10);

    // Releasing pointer hides the preview
    fireEvent.pointerUp(slider);
    expect(screen.queryByTestId("scrubber-page-preview")).toBeNull();

    // Hover then mouseLeave hides the preview
    fireEvent.mouseMove(track, { clientX: 120 });
    expect(screen.getByTestId("scrubber-page-preview")).toBeTruthy();
    fireEvent.mouseLeave(track);
    expect(screen.queryByTestId("scrubber-page-preview")).toBeNull();
  });

  it("toggles the optional bottom thumbnail strip and jumps directly to any clicked page", () => {
    const onPageChange = vi.fn();
    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={SAMPLE_IMAGES}
        initialIndex={0}
        onClose={vi.fn()}
        onPageChange={onPageChange}
      />,
    );

    expect(screen.queryByTestId("viewer-thumbnail-strip")).toBeNull();

    const toggleBtn = screen.getByTestId("toggle-thumbnail-strip");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");

    const strip = screen.getByTestId("viewer-thumbnail-strip");
    const items = within(strip).getAllByTestId("thumbnail-strip-item");
    expect(items).toHaveLength(10);
    expect(items[0].getAttribute("aria-current")).toBe("page");

    // Click directly on page 7
    fireEvent.click(items[6]);
    expect(onPageChange).toHaveBeenCalledWith(6, 10);
    expect(items[6].getAttribute("aria-current")).toBe("page");

    // Close thumbnail strip
    fireEvent.click(toggleBtn);
    expect(screen.queryByTestId("viewer-thumbnail-strip")).toBeNull();
  });
});
