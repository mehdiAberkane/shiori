import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeScrollbarMarkers,
  filterAndSortImages,
} from "../lib/imageGridTools";
import type { ImageEntry } from "../types/catalog";
import { VirtualizedImageGrid } from "./VirtualizedImageGrid";

const PAGES: ImageEntry[] = [
  {
    id: "img_1",
    name: "001.jpg",
    extension: "jpg",
    sizeBytes: 100_000,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 1000,
    height: 1500,
  },
  {
    id: "img_2",
    name: "002.gif",
    extension: "gif",
    sizeBytes: 500_000,
    modifiedMs: 1_700_000_020_000,
    isAnimatedGif: true,
    width: 800,
    height: 800,
  },
  {
    id: "img_3",
    name: "003.png",
    extension: "png",
    sizeBytes: 250_000,
    modifiedMs: 1_700_000_010_000,
    isAnimatedGif: false,
    width: 2400,
    height: 1600,
  },
];

describe("Image grid sort, filters, jump-to-page and scrollbar markers (SHI-161)", () => {
  afterEach(() => {
    cleanup();
  });

  it("sorts by name, date, size, dimensions and filters GIF / bookmarked while preserving originalIndex", () => {
    const bySizeDesc = filterAndSortImages(PAGES, {
      sortBy: "size",
      sortDir: "desc",
      gifOnly: false,
      bookmarkedOnly: false,
    });
    expect(bySizeDesc.map((x) => x.image.name)).toEqual([
      "002.gif",
      "003.png",
      "001.jpg",
    ]);
    expect(bySizeDesc.map((x) => x.originalIndex)).toEqual([1, 2, 0]);

    const byDimensionsDesc = filterAndSortImages(PAGES, {
      sortBy: "dimensions",
      sortDir: "desc",
      gifOnly: false,
      bookmarkedOnly: false,
    });
    expect(byDimensionsDesc[0].image.name).toBe("003.png");

    const gifOnly = filterAndSortImages(PAGES, {
      sortBy: "name",
      sortDir: "asc",
      gifOnly: true,
      bookmarkedOnly: false,
    });
    expect(gifOnly.map((x) => x.originalIndex)).toEqual([1]);

    const markers = computeScrollbarMarkers(bySizeDesc, new Set([2]), 0);
    expect(markers).toEqual([
      expect.objectContaining({ kind: "bookmark", originalIndex: 2, displayedIndex: 1 }),
      expect.objectContaining({ kind: "resume", originalIndex: 0, displayedIndex: 2 }),
    ]);
  });

  it("filters GIFs and bookmarks in UI, opens the true original page index, and renders scrollbar markers", async () => {
    const user = userEvent.setup();
    const onOpenPage = vi.fn();

    render(
      <VirtualizedImageGrid
        images={PAGES}
        bookmarkedPageIndices={new Set([2])}
        resumePageIndex={1}
        onOpenPage={onOpenPage}
      />,
    );

    // Scrollbar markers for bookmark (page 3) and resume (page 2)
    expect(screen.getByTestId("scrollbar-bookmark-marker")).toBeTruthy();
    expect(screen.getByTestId("scrollbar-resume-marker")).toBeTruthy();

    // Filter GIF only -> only 002.gif shown; double-clicking opens originalIndex 1
    await user.click(screen.getByRole("button", { name: /GIF seulement/i }));
    const grid = screen.getByTestId("virtualized-image-grid");
    expect(within(grid).queryByText("001.jpg")).toBeNull();
    const gifCard = within(grid).getByText("002.gif").closest("button");
    expect(gifCard).toBeTruthy();
    await user.dblClick(gifCard!);
    expect(onOpenPage).toHaveBeenCalledWith(1);

    // Jump to page 3 -> clears incompatible filter and renders 003.png again
    const jumpInput = screen.getByLabelText("Aller à la page");
    await user.type(jumpInput, "3");
    await user.click(screen.getByRole("button", { name: /Atteindre la page/i }));
    expect(within(screen.getByTestId("virtualized-image-grid")).getByText("003.png")).toBeTruthy();
  });
});
