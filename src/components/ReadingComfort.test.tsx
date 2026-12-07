import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_READING_COMFORT,
  buildComfortCssFilter,
  buildCropStyle,
  loadReadingComfort,
  saveReadingComfort,
} from "../lib/readingComfort";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";

const sampleImages: ImageEntry[] = [
  {
    id: "img_c1",
    name: "001.png",
    extension: "png",
    sizeBytes: 120_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
  {
    id: "img_c2",
    name: "002.png",
    extension: "png",
    sizeBytes: 120_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
];

describe("Reading comfort: auto margin crop, brightness, warmth & night mode (SHI-32)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("builds GPU CSS filters and crop styles and persists per-folder settings", () => {
    expect(buildComfortCssFilter(DEFAULT_READING_COMFORT)).toBeUndefined();
    const filter = buildComfortCssFilter({
      autoCropMargins: true,
      brightness: 90,
      contrast: 115,
      warmth: 20,
      nightMode: true,
    });
    expect(filter).toContain("brightness(90%)");
    expect(filter).toContain("contrast(115%)");
    expect(filter).toContain("sepia(20%)");
    expect(filter).toContain("invert(88%)");

    const crop = buildCropStyle({ top: 0.1, right: 0.1, bottom: 0.1, left: 0.1 });
    expect(crop.clipPath).toContain("inset(10.00% 10.00% 10.00% 10.00%)");
    expect(crop.transform).toContain("scale(");
    expect(buildCropStyle({ top: 0, right: 0, bottom: 0, left: 0 })).toEqual({});

    saveReadingComfort(
      { ...DEFAULT_READING_COMFORT, nightMode: true, warmth: 15 },
      "Berserk",
    );
    expect(loadReadingComfort("Berserk").nightMode).toBe(true);
    expect(loadReadingComfort("Berserk").warmth).toBe(15);
  });

  it("applies night mode, auto margin crop, sliders and keyboard shortcuts in ImageViewer", async () => {
    const user = userEvent.setup();
    render(
      <ImageViewer
        folderName="Berserk"
        images={sampleImages}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );

    const layer = screen.getByTestId("viewer-zoom-layer");
    expect(layer.getAttribute("data-night-mode")).toBe("false");

    // Open comfort panel via button
    await user.click(screen.getByRole("button", { name: /Confort de lecture/i }));
    const panel = await screen.findByRole("region", {
      name: /Panneau de confort de lecture/i,
    });

    // Toggle night mode via shortcut N
    fireEvent.keyDown(window, { key: "n" });
    expect(layer.getAttribute("data-night-mode")).toBe("true");
    expect(layer.style.filter).toContain("invert(88%)");

    // Toggle auto margin crop via shortcut M -> triggers detectImageMargins & clipPath
    fireEvent.keyDown(window, { key: "m" });
    await waitFor(() => {
      expect(layer.getAttribute("data-auto-crop")).toBe("true");
      expect(layer.style.clipPath).toContain("inset(");
    });

    // Adjust brightness slider and reset
    const brightnessSlider = within(panel).getByRole("slider", {
      name: /Luminosité/i,
    });
    fireEvent.change(brightnessSlider, { target: { value: "80" } });
    expect(layer.style.filter).toContain("brightness(80%)");

    await user.click(within(panel).getByRole("button", { name: /Réinitialiser/i }));
    expect(layer.getAttribute("data-night-mode")).toBe("false");
    expect(layer.getAttribute("data-auto-crop")).toBe("false");
  });
});
