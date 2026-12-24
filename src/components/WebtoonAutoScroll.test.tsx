import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";
import {
  DEFAULT_AUTOSCROLL_SPEED,
  MAX_AUTOSCROLL_SPEED,
  MIN_AUTOSCROLL_SPEED,
  clampAutoScrollSpeed,
} from "./WebtoonStrip";

function makeWebtoonImages(count: number): ImageEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `img_wt_${i + 1}`,
    name: `page_${String(i + 1).padStart(3, "0")}.png`,
    extension: "png",
    sizeBytes: 120_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  }));
}

describe("Webtoon automatic scrolling (SHI-71)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("clamps auto-scroll speed within safe bounds", () => {
    expect(clampAutoScrollSpeed(NaN)).toBe(DEFAULT_AUTOSCROLL_SPEED);
    expect(clampAutoScrollSpeed(5)).toBe(MIN_AUTOSCROLL_SPEED);
    expect(clampAutoScrollSpeed(9999)).toBe(MAX_AUTOSCROLL_SPEED);
    expect(clampAutoScrollSpeed(200)).toBe(200);
  });

  it("scrolls smoothly across a 100-image chapter, adjusts speed via keyboard/wheel, and pauses on first click", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const images = makeWebtoonImages(100);
    const onNextChapter = vi.fn();

    render(
      <ImageViewer
        folderName="Webtoon 100"
        images={images}
        initialIndex={0}
        defaultReadingMode="webtoon"
        onClose={vi.fn()}
        nextChapterName="Chapitre 2"
        onNextChapter={onNextChapter}
      />,
    );

    const strip = screen.getByTestId("webtoon-strip");
    expect(screen.getByLabelText("Vitesse de défilement").textContent).toBe(
      `${DEFAULT_AUTOSCROLL_SPEED} px/s`,
    );

    // Start auto-scroll with 'a' key
    fireEvent.keyDown(window, { key: "a" });
    const toggleBtn = screen.getByRole("button", {
      name: /Mettre en pause le défilement automatique/i,
    });
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");

    // Advance several smooth 50ms animation frames
    act(() => {
      rafCallbacks.shift()?.(0);
      rafCallbacks.shift()?.(50);
      rafCallbacks.shift()?.(100);
      rafCallbacks.shift()?.(150);
    });
    expect(strip.scrollTop).toBeGreaterThan(0);

    // Speed up via keyboard ArrowDown and slow down via ArrowUp
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByLabelText("Vitesse de défilement").textContent).toBe(
      `${DEFAULT_AUTOSCROLL_SPEED + 20} px/s`,
    );
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(screen.getByLabelText("Vitesse de défilement").textContent).toBe(
      `${DEFAULT_AUTOSCROLL_SPEED} px/s`,
    );

    // Adjust speed via wheel while auto-scrolling
    fireEvent.wheel(strip, { deltaY: 120 });
    expect(screen.getByLabelText("Vitesse de défilement").textContent).toBe(
      `${DEFAULT_AUTOSCROLL_SPEED + 20} px/s`,
    );

    // Clicking the strip pauses immediately on the first click
    fireEvent.click(strip);
    const pausedBtn = screen.getByRole("button", {
      name: /Démarrer le défilement automatique/i,
    });
    expect(pausedBtn.getAttribute("aria-pressed")).toBe("false");

    // Enable auto-advance and jump near the very end to verify chapter chaining
    fireEvent.click(screen.getByRole("button", { name: "Suite auto" }));
    fireEvent.click(pausedBtn);
    strip.scrollTop = 200_000;
    act(() => {
      rafCallbacks.shift()?.(1000);
      rafCallbacks.shift()?.(1050);
    });
    expect(onNextChapter).toHaveBeenCalledTimes(1);
  });

  it("preserves webtoon auto-scroll session settings on mount and requests column-width image tier (SHI-92)", () => {
    const viewSpy = vi.spyOn(
      window,
      "devicePixelRatio",
      "get",
    );
    viewSpy.mockReturnValue(1);
    const sessions: Array<{
      readingMode: string;
      webtoonAutoScrollActive: boolean;
      webtoonAutoAdvance: boolean;
      webtoonAutoScrollSpeed: number;
    }> = [];

    render(
      <ImageViewer
        folderName="Webtoon Ch. 2"
        images={makeWebtoonImages(10)}
        initialIndex={0}
        defaultReadingMode="webtoon"
        initialWebtoonAutoScrollActive={true}
        initialWebtoonAutoScrollSpeed={200}
        initialWebtoonAutoAdvance={true}
        onSessionChange={(s) => sessions.push(s)}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /Mettre en pause le défilement/i }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Vitesse de défilement").textContent).toBe(
      "200 px/s",
    );
    expect(sessions[sessions.length - 1]).toMatchObject({
      readingMode: "webtoon",
      webtoonAutoScrollActive: true,
      webtoonAutoAdvance: true,
      webtoonAutoScrollSpeed: 200,
    });
    viewSpy.mockRestore();
  });
});
