import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";

const SAMPLE_IMAGES: ImageEntry[] = [
  {
    id: "img_1",
    name: "01.png",
    extension: "png",
    sizeBytes: 12000,
    modifiedMs: 1000,
    isAnimatedGif: false,
    width: 1200,
    height: 1800,
  },
  {
    id: "img_2",
    name: "02_anim.gif",
    extension: "gif",
    sizeBytes: 45000,
    modifiedMs: 2000,
    isAnimatedGif: true,
    width: 800,
    height: 600,
  },
  {
    id: "img_3",
    name: "03.png",
    extension: "png",
    sizeBytes: 15000,
    modifiedMs: 3000,
    isAnimatedGif: false,
    width: 1200,
    height: 1800,
  },
];

describe("ImageViewer zoom/pan, GIF controls and slideshow (SHI-8)", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("supports zoom buttons, quick loupe toggle, and reset to 100%", () => {
    render(
      <ImageViewer
        folderName="Test Chapter"
        images={SAMPLE_IMAGES}
        initialIndex={0}
        onClose={() => {}}
      />,
    );

    const resetBtn = screen.getByRole("button", { name: /Réinitialiser le zoom/i });
    expect(resetBtn.textContent).toBe("100%");

    fireEvent.click(screen.getByRole("button", { name: /^Zoomer$/i }));
    expect(resetBtn.textContent).toBe("125%");

    fireEvent.click(screen.getByRole("button", { name: /Loupe rapide/i }));
    expect(resetBtn.textContent).toBe("100%");

    fireEvent.click(screen.getByRole("button", { name: /Loupe rapide/i }));
    expect(resetBtn.textContent).toBe("250%");

    fireEvent.click(resetBtn);
    expect(resetBtn.textContent).toBe("100%");
  });

  it("displays interactive GIF controls when viewing an animated GIF", () => {
    render(
      <ImageViewer
        folderName="Test Chapter"
        images={SAMPLE_IMAGES}
        initialIndex={1}
        onClose={() => {}}
      />,
    );

    const gifControls = screen.getByRole("group", { name: /Contrôles GIF/i });
    expect(gifControls).toBeTruthy();

    const pauseBtn = screen.getByRole("button", { name: /Mettre le GIF en pause/i });
    fireEvent.click(pauseBtn);
    expect(screen.getByRole("button", { name: /Lire le GIF/i })).toBeTruthy();

    const speedSelect = screen.getByRole("combobox", { name: /Vitesse du GIF/i }) as HTMLSelectElement;
    fireEvent.change(speedSelect, { target: { value: "2" } });
    expect(speedSelect.value).toBe("2");
  });

  it("advances pages automatically in slideshow mode and stops at the last page", async () => {
    vi.useFakeTimers();
    render(
      <ImageViewer
        folderName="Test Chapter"
        images={SAMPLE_IMAGES}
        initialIndex={0}
        onClose={() => {}}
      />,
    );

    const intervalSelect = screen.getByRole("combobox", {
      name: /Intervalle du diaporama/i,
    });
    fireEvent.change(intervalSelect, { target: { value: "1500" } });

    fireEvent.click(screen.getByRole("button", { name: /Démarrer le diaporama/i }));
    expect(screen.getByText("1 / 3")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });
    expect(screen.getByText("2 / 3")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });
    expect(screen.getByText("3 / 3")).toBeTruthy();

    // Auto-stops cleanly after reaching the final page
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });
    expect(
      screen.getByRole("button", { name: /Démarrer le diaporama/i }),
    ).toBeTruthy();
  });
});
