import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeJustifiedRows,
  isWideDoublePage,
} from "../lib/justifiedLayout";
import type { ImageEntry } from "../types/catalog";
import { VirtualizedImageGrid } from "./VirtualizedImageGrid";

const MIXED_IMAGES: ImageEntry[] = [
  {
    id: "p1",
    name: "001_portrait.jpg",
    extension: "jpg",
    sizeBytes: 120_000,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
  {
    id: "p2",
    name: "002_spread.jpg",
    extension: "jpg",
    sizeBytes: 260_000,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 2400,
    height: 1200,
  },
  {
    id: "p3",
    name: "003_square.gif",
    extension: "gif",
    sizeBytes: 150_000,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: true,
    width: null,
    height: null,
  },
];

describe("Justified aspect-ratio grid and wide double-page badge (SHI-160)", () => {
  beforeEach(() => {
    window.localStorage.removeItem("shiori:image-grid-layout");
  });

  afterEach(() => {
    cleanup();
  });

  it("detects wide double pages and computes justified rows preserving real proportions", () => {
    expect(isWideDoublePage(MIXED_IMAGES[0])).toBe(false);
    expect(isWideDoublePage(MIXED_IMAGES[1])).toBe(true);
    expect(isWideDoublePage(MIXED_IMAGES[2])).toBe(false);

    const layout = computeJustifiedRows(MIXED_IMAGES, 900, 240, 12);
    expect(layout.rows.length).toBeGreaterThanOrEqual(1);
    const allCells = layout.rows.flatMap((r) => r.items);
    expect(allCells.length).toBe(3);
    // Wide 2:1 spread must be wider than portrait 2:3 page in the same layout
    const portraitCell = allCells.find((c) => c.index === 0)!;
    const spreadCell = allCells.find((c) => c.index === 1)!;
    expect(spreadCell.width / spreadCell.height).toBeCloseTo(2, 1);
    expect(portraitCell.width / portraitCell.height).toBeCloseTo(800 / 1200, 1);
  });

  it("shows 2P badge on wide pages, switches to justified mode, and handles selection/open/quick-copy/context-menu", async () => {
    const user = userEvent.setup();
    const onSelectImage = vi.fn();
    const onOpenPage = vi.fn();
    const onQuickCopyImage = vi.fn();
    const onSetFolderCover = vi.fn();

    render(
      <VirtualizedImageGrid
        images={MIXED_IMAGES}
        bookmarkedPageIndices={new Set([0])}
        selectedImageIds={new Set(["p1"])}
        onSelectImage={onSelectImage}
        onOpenPage={onOpenPage}
        onQuickCopyImage={onQuickCopyImage}
        onSetFolderCover={onSetFolderCover}
      />,
    );

    // Classic grid shows exactly 1 wide badge (for 002_spread.jpg)
    expect(screen.getByTestId("virtualized-image-grid")).toBeTruthy();
    expect(screen.getAllByTestId("page-wide-badge").length).toBe(1);

    // Switch to justified proportions mode
    await user.click(screen.getByRole("button", { name: /Proportions/i }));
    const justified = screen.getByTestId("justified-image-grid");
    expect(justified).toBeTruthy();
    expect(screen.getAllByTestId("page-wide-badge").length).toBe(1);

    // Exercise scroll, click, double-click, Enter, quick-copy and context menu
    fireEvent.scroll(justified, { target: { scrollTop: 40 } });
    const firstCardBtn = screen.getByAltText("001_portrait.jpg").closest("button")!;
    await user.click(firstCardBtn);
    expect(onSelectImage).toHaveBeenCalled();

    await user.dblClick(firstCardBtn);
    expect(onOpenPage).toHaveBeenCalledWith(0);

    fireEvent.keyDown(firstCardBtn, { key: "Enter" });
    expect(onOpenPage).toHaveBeenCalledTimes(2);

    await user.click(
      screen.getByRole("button", { name: "Copie rapide de 001_portrait.jpg" }),
    );
    expect(onQuickCopyImage).toHaveBeenCalledWith(MIXED_IMAGES[0]);

    fireEvent.contextMenu(firstCardBtn.parentElement!);
    expect(screen.getByRole("menu")).toBeTruthy();

    // Switch back to classic grid
    await user.click(screen.getByRole("button", { name: /^Grille$/i }));
    expect(screen.getByTestId("virtualized-image-grid")).toBeTruthy();
  });
});
