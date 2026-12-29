import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOVER_SCRUB_DWELL_MS,
  buildSubfolderMosaicCovers,
  clearFolderScrubCache,
  computeHoverScrubSlot,
  pickHoverScrubSamples,
} from "../lib/folderPreview";
import type { FolderEntry, ImageEntry } from "../types/catalog";
import { VirtualizedFolderGrid } from "./VirtualizedFolderGrid";

function makeImg(idx: number): ImageEntry {
  return {
    id: `img_${idx}`,
    name: `page_${idx}.jpg`,
    extension: "jpg",
    sizeBytes: 100_000,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  };
}

describe("Folder hover scrub preview and 4-cover mosaic (SHI-158)", () => {
  beforeEach(() => {
    clearFolderScrubCache();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("maps horizontal coordinates to 0/25/50/75% slots and builds 4-cover mosaics", () => {
    expect(computeHoverScrubSlot(10, 0, 200)).toBe(0);
    expect(computeHoverScrubSlot(60, 0, 200)).toBe(1);
    expect(computeHoverScrubSlot(110, 0, 200)).toBe(2);
    expect(computeHoverScrubSlot(190, 0, 200)).toBe(3);

    const pages = Array.from({ length: 20 }, (_, i) => makeImg(i));
    const samples = pickHoverScrubSamples(pages);
    expect(samples.map((s) => s.id)).toEqual(["img_0", "img_4", "img_9", "img_14"]);

    const folders: FolderEntry[] = [
      {
        id: "series_1",
        libraryId: "lib_1",
        parentId: "root",
        name: "My Series",
        relativePath: "My Series",
        imageCount: 0,
        subfolderCount: 4,
        totalImageCount: 80,
        coverImageId: "cov_1",
      },
      ...[1, 2, 3, 4].map((n) => ({
        id: `ch_${n}`,
        libraryId: "lib_1",
        parentId: "series_1",
        name: `Ch ${n}`,
        relativePath: `My Series/Ch ${n}`,
        imageCount: 20,
        subfolderCount: 0,
        totalImageCount: 20,
        coverImageId: `cov_${n}`,
      })),
    ];

    const mosaicMap = buildSubfolderMosaicCovers(folders);
    expect(mosaicMap.get("series_1")?.map((c) => c.imageId)).toEqual([
      "cov_1",
      "cov_2",
      "cov_3",
      "cov_4",
    ]);
  });

  it("waits for a brief dwell before loading hover scrub previews and displays 4-cover mosaic for containers", async () => {
    const loader = vi
      .fn<(folderId: string) => Promise<ImageEntry[]>>()
      .mockResolvedValue(Array.from({ length: 12 }, (_, i) => makeImg(i)));

    const leafFolder: FolderEntry = {
      id: "fld_leaf",
      libraryId: "lib_1",
      parentId: "root",
      name: "Chapitre 1",
      relativePath: "Chapitre 1",
      imageCount: 12,
      subfolderCount: 0,
      totalImageCount: 12,
      coverImageId: "img_0",
    };
    const containerFolder: FolderEntry = {
      id: "fld_series",
      libraryId: "lib_1",
      parentId: "root",
      name: "Série A",
      relativePath: "Série A",
      imageCount: 0,
      subfolderCount: 4,
      totalImageCount: 40,
      coverImageId: "cov_1",
    };

    const mosaicMap = new Map([
      [
        "fld_series",
        [
          { imageId: "cov_1", name: "Ch 1" },
          { imageId: "cov_2", name: "Ch 2" },
          { imageId: "cov_3", name: "Ch 3" },
          { imageId: "cov_4", name: "Ch 4" },
        ],
      ],
    ]);

    render(
      <VirtualizedFolderGrid
        folders={[leafFolder, containerFolder]}
        selectedFolderId={null}
        showRelativePath={false}
        mosaicCoversByFolder={mosaicMap}
        loadFolderPreviewImages={loader}
        onOpenFolder={vi.fn()}
      />,
    );

    // Container folder shows 4-cover mosaic
    const mosaic = screen.getByTestId("folder-mosaic-cover");
    expect(mosaic.querySelectorAll("img").length).toBe(4);

    // Hover over leaf cover at 50% width -> loader NOT called immediately (dwell guard)
    const coverImg = screen.getByAltText("Couverture de Chapitre 1");
    const coverContainer = coverImg.parentElement!;
    vi.spyOn(coverContainer, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 260,
      right: 200,
      bottom: 260,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.mouseMove(coverContainer, { clientX: 110 });
    expect(loader).not.toHaveBeenCalled();
    expect(screen.getByTestId("folder-hover-scrub-indicator")).toBeTruthy();

    // After dwell timeout, loader resolves and shows the 50% sample image
    await act(async () => {
      vi.advanceTimersByTime(HOVER_SCRUB_DWELL_MS + 10);
      await Promise.resolve();
    });

    expect(loader).toHaveBeenCalledWith("fld_leaf");
    expect(screen.getByTestId("folder-hover-scrub-image")).toBeTruthy();

    // Mouse leave restores normal cover and hides indicator
    fireEvent.mouseLeave(coverContainer);
    expect(screen.queryByTestId("folder-hover-scrub-indicator")).toBeNull();
  });
});
