import { describe, expect, it } from "vitest";
import { buildFolderIndex } from "./explorer";
import { buildHomeDashboard } from "./homeDashboard";
import type { FolderEntry, ReadingProgress } from "../types/catalog";

describe("homeDashboard performance on large libraries (SHI-52)", () => {
  it("computes dashboard on 10,000 folders and 300 in-progress chapters quickly using childrenByParent", () => {
    const folders: FolderEntry[] = [
      {
        id: "root",
        libraryId: "lib_perf",
        name: "Root",
        relativePath: "",
        parentId: null,
        imageCount: 0,
        totalImageCount: 10_000,
        subfolderCount: 100,
        coverImageId: null,
        addedAtMs: 1_000,
      },
    ];

    const progressByFolder: Record<string, ReadingProgress> = {};
    for (let s = 0; s < 100; s++) {
      const seriesId = `series_${s}`;
      folders.push({
        id: seriesId,
        libraryId: "lib_perf",
        name: `Series ${s}`,
        relativePath: `Series ${s}`,
        parentId: "root",
        imageCount: 0,
        totalImageCount: 100,
        subfolderCount: 99,
        coverImageId: null,
        addedAtMs: 2_000 + s,
      });
      for (let c = 1; c <= 99; c++) {
        const chId = `ch_${s}_${c}`;
        folders.push({
          id: chId,
          libraryId: "lib_perf",
          name: `Chapter ${c}`,
          relativePath: `Series ${s}/Chapter ${c}`,
          parentId: seriesId,
          imageCount: 20,
          totalImageCount: 20,
          subfolderCount: 0,
          coverImageId: `img_${chId}`,
          addedAtMs: 3_000 + s * 100 + c,
        });
        if (c <= 3) {
          progressByFolder[chId] = {
            folderId: chId,
            lastPageIndex: 5,
            totalPages: 20,
            completed: false,
            updatedAtMs: 10_000 + s * 10 + c,
          };
        }
      }
    }

    const index = buildFolderIndex(folders);
    const start = performance.now();
    const dashboard = buildHomeDashboard(
      folders,
      progressByFolder,
      12,
      index.childrenByParent,
    );
    const elapsedMs = performance.now() - start;

    expect(dashboard.continueReading).toHaveLength(12);
    expect(dashboard.continueReading[0].nextUnreadChapter).not.toBeNull();
    expect(elapsedMs).toBeLessThan(250);
  });
});
