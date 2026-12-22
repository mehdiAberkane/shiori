import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageEntry } from "../types/catalog";
import { VirtualizedImageGrid } from "./VirtualizedImageGrid";

afterEach(() => {
  cleanup();
});

describe("VirtualizedImageGrid", () => {
  it("mounts fewer than 80 cards in the DOM for a 5,000-page folder", () => {
    const onOpenPage = vi.fn();
    const pages: ImageEntry[] = Array.from({ length: 5_000 }, (_, i) => ({
      id: `page_${i + 1}`,
      name: `${String(i + 1).padStart(4, "0")}.webp`,
      extension: i === 2 ? "gif" : "webp",
      sizeBytes: 320_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: i === 2,
      width: 800,
      height: 1200,
    }));

    render(<VirtualizedImageGrid images={pages} onOpenPage={onOpenPage} />);

    const grid = screen.getByTestId("virtualized-image-grid");
    const buttons = grid.querySelectorAll("button");

    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.length).toBeLessThan(80);
    expect(screen.getByText("GIF")).toBeTruthy();

    fireEvent.click(buttons[1]);
    expect(onOpenPage).not.toHaveBeenCalled();

    fireEvent.doubleClick(buttons[1]);
    expect(onOpenPage).toHaveBeenCalledWith(1);
  });
});
