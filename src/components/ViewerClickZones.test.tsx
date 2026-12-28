import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveClickZoneAction } from "../lib/viewerClickZones";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";

const PAGES: ImageEntry[] = Array.from({ length: 5 }, (_, idx) => ({
  id: `cz_img_${idx + 1}`,
  name: `00${idx + 1}.png`,
  extension: "png",
  sizeBytes: 100_000,
  modifiedMs: 1_760_000_000_000,
  isAnimatedGif: false,
  width: 800,
  height: 1200,
}));

describe("resolveClickZoneAction (SHI-123)", () => {
  it("inverts left/right zones in RTL manga mode vs LTR mode", () => {
    expect(
      resolveClickZoneAction({
        clientX: 100,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "rtl",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("next");

    expect(
      resolveClickZoneAction({
        clientX: 900,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "rtl",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("prev");

    expect(
      resolveClickZoneAction({
        clientX: 100,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "ltr",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("prev");

    expect(
      resolveClickZoneAction({
        clientX: 900,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "ltr",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("next");

    expect(
      resolveClickZoneAction({
        clientX: 500,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "rtl",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("toggle-chrome");
  });

  it("disables edge zones in webtoon mode, while zoomed, or when disabled", () => {
    expect(
      resolveClickZoneAction({
        clientX: 100,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "webtoon",
        readingDirection: "rtl",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("none");

    expect(
      resolveClickZoneAction({
        clientX: 500,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "webtoon",
        readingDirection: "rtl",
        isZoomed: false,
        enabled: true,
      }),
    ).toBe("toggle-chrome");

    expect(
      resolveClickZoneAction({
        clientX: 100,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "rtl",
        isZoomed: true,
        enabled: true,
      }),
    ).toBe("none");

    expect(
      resolveClickZoneAction({
        clientX: 100,
        rectLeft: 0,
        rectWidth: 1000,
        zoneWidthPercent: 30,
        readingMode: "single",
        readingDirection: "rtl",
        isZoomed: false,
        enabled: false,
      }),
    ).toBe("none");
  });
});

describe("ImageViewer click zones integration (SHI-123)", () => {
  afterEach(() => {
    cleanup();
  });

  it("turns pages on left/right edge clicks (RTL) and toggles chrome on center click", () => {
    const onPageChange = vi.fn();
    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={PAGES}
        initialIndex={0}
        defaultReadingDirection="rtl"
        clickZonesEnabled={true}
        clickZoneWidthPercent={30}
        onClose={vi.fn()}
        onPageChange={onPageChange}
      />,
    );

    const stage = screen.getByTestId("viewer-stage");
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // RTL: left edge click advances to page 2 (index 1)
    fireEvent.click(stage, { clientX: 100, button: 0 });
    expect(onPageChange).toHaveBeenCalledWith(1, 5);

    // RTL: right edge click goes back to page 1 (index 0)
    fireEvent.click(stage, { clientX: 900, button: 0 });
    expect(onPageChange).toHaveBeenCalledWith(0, 5);

    // Center click toggles header/footer bars opacity
    const header = screen.getByRole("banner");
    expect(header.className).toContain("opacity-100");
    fireEvent.click(stage, { clientX: 500, button: 0 });
    expect(header.className).toContain("opacity-0");
    fireEvent.click(stage, { clientX: 500, button: 0 });
    expect(header.className).toContain("opacity-100");
  });

  it("does nothing when clickZonesEnabled is false", () => {
    const onPageChange = vi.fn();
    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={PAGES}
        initialIndex={0}
        defaultReadingDirection="rtl"
        clickZonesEnabled={false}
        onClose={vi.fn()}
        onPageChange={onPageChange}
      />,
    );

    const stage = screen.getByTestId("viewer-stage");
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.click(stage, { clientX: 100, button: 0 });
    // Only initial call (0, 5), no page turn
    expect(onPageChange).toHaveBeenCalledTimes(1);
    expect(onPageChange).toHaveBeenCalledWith(0, 5);
  });
});
