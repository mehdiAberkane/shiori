import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeServedImageTier,
  formatImageFileSize,
  scalingFilterToCssImageRendering,
} from "../lib/viewerScale";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer, type ViewerSessionState } from "./ImageViewer";

const SAMPLE_IMAGES: ImageEntry[] = [
  {
    id: "img_large_scan",
    name: "page_001.webp",
    extension: "webp",
    sizeBytes: 2_621_440,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 4000,
    height: 6000,
  },
  {
    id: "img_small_scan",
    name: "page_002.png",
    extension: "png",
    sizeBytes: 307_200,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 900,
    height: 1200,
  },
];

describe("Image details HUD and per-series scaling filter (SHI-162)", () => {
  afterEach(() => {
    cleanup();
  });

  it("formats file sizes, maps scaling filters to CSS, and detects served tiers accurately", () => {
    expect(formatImageFileSize(512)).toBe("512 o");
    expect(formatImageFileSize(307_200)).toBe("300,0 Ko");
    expect(formatImageFileSize(2_621_440)).toBe("2,50 Mo");

    expect(scalingFilterToCssImageRendering("smooth")).toBe("auto");
    expect(scalingFilterToCssImageRendering("crisp")).toBe("crisp-edges");
    expect(scalingFilterToCssImageRendering("pixelated")).toBe("pixelated");

    // 4000px wide image in contain mode on 1920x1080 -> downscaled variant
    expect(
      describeServedImageTier(
        { width: 4000, height: 6000, isAnimatedGif: false },
        "contain",
        "single",
        1920,
        1080,
        1,
      ),
    ).toEqual({ kind: "variant", tierWidthPx: 1280, reason: "downscaled" });

    // Same image in 1:1 mode -> original
    expect(
      describeServedImageTier(
        { width: 4000, height: 6000, isAnimatedGif: false },
        "actual",
        "single",
        1920,
        1080,
        1,
      ),
    ).toEqual({ kind: "original", tierWidthPx: null, reason: "actual" });

    // Small 900px image fits inside 1280px tier -> original served untouched
    expect(
      describeServedImageTier(
        { width: 900, height: 1200, isAnimatedGif: false },
        "contain",
        "single",
        1920,
        1080,
        1,
      ),
    ).toEqual({ kind: "original", tierWidthPx: 1280, reason: "fits-tier" });
  });

  it("toggles the image details overlay with key I and indicates when the original is loaded", async () => {
    const user = userEvent.setup();
    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={SAMPLE_IMAGES}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("viewer-image-info-hud")).toBeNull();

    // Press I to open details HUD
    fireEvent.keyDown(window, { key: "i" });
    const hud = await screen.findByTestId("viewer-image-info-hud");
    expect(within(hud).getByText("page_001.webp")).toBeTruthy();
    expect(within(hud).getByText("4000 × 6000 px")).toBeTruthy();
    expect(within(hud).getByText("2,50 Mo")).toBeTruthy();
    expect(within(hud).getByText("WEBP")).toBeTruthy();
    expect(within(hud).getByTestId("image-info-variant-badge")).toBeTruthy();

    // Switch to 1:1 via HUD button -> original badge appears
    await user.click(
      within(hud).getByRole("button", { name: /Charger l'original/i }),
    );
    expect(within(hud).getByTestId("image-info-original-badge")).toBeTruthy();
    expect(within(hud).getByText("Original (1:1)")).toBeTruthy();

    // Press I again to hide details HUD
    fireEvent.keyDown(window, { key: "I" });
    expect(screen.queryByTestId("viewer-image-info-hud")).toBeNull();
  });

  it("switches scaling filter between smooth, crisp and pixelated and propagates it to series session", async () => {
    const user = userEvent.setup();
    const onSessionChange = vi.fn<(session: ViewerSessionState) => void>();

    render(
      <ImageViewer
        folderName="Retro Scan"
        images={SAMPLE_IMAGES}
        initialIndex={1}
        defaultScalingFilter="smooth"
        onSessionChange={onSessionChange}
        onClose={vi.fn()}
      />,
    );

    // Open comfort panel
    await user.click(screen.getByRole("button", { name: /Confort de lecture/i }));
    const group = screen.getByRole("group", { name: /Rendu à l'agrandissement/i });

    await user.click(within(group).getByRole("button", { name: "Pixelisé" }));
    const zoomLayer = screen.getByTestId("viewer-zoom-layer");
    expect(zoomLayer.getAttribute("data-scaling-filter")).toBe("pixelated");
    const img = screen.getByAltText("Retro Scan — page_002.png") as HTMLImageElement;
    expect(img.style.imageRendering).toBe("pixelated");
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scalingFilter: "pixelated" }),
    );

    await user.click(within(group).getByRole("button", { name: "Net" }));
    expect(zoomLayer.getAttribute("data-scaling-filter")).toBe("crisp");
    expect(img.style.imageRendering).toBe("crisp-edges");
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scalingFilter: "crisp" }),
    );
  });
});
