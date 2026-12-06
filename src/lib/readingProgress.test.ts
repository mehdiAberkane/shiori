import { describe, expect, it } from "vitest";
import type { FolderEntry, ReadingProgress } from "../types/catalog";
import { buildFolderIndex } from "./explorer";
import {
  computeProgressPercent,
  findAdjacentReadableFolder,
  getFolderReadingStatus,
  getResumePageIndex,
} from "./readingProgress";

function makeFolder(
  id: string,
  parentId: string | null,
  name: string,
  imageCount: number,
): FolderEntry {
  return {
    id,
    libraryId: "lib_1",
    parentId,
    name,
    relativePath: parentId ? name : "",
    imageCount,
    subfolderCount: 0,
    totalImageCount: imageCount,
    coverImageId: imageCount > 0 ? `cov_${id}` : null,
  };
}

describe("readingProgress", () => {
  it("computes unread, in_progress and read status with clamped resume page", () => {
    expect(getFolderReadingStatus(undefined, 10)).toBe("unread");
    expect(getResumePageIndex(undefined, 10)).toBe(0);
    expect(computeProgressPercent(undefined, 10)).toBe(0);

    const mid: ReadingProgress = {
      folderId: "f1",
      lastPageIndex: 3,
      totalPages: 10,
      completed: false,
      updatedAtMs: 1000,
    };
    expect(getFolderReadingStatus(mid, 10)).toBe("in_progress");
    expect(getResumePageIndex(mid, 10)).toBe(3);
    expect(computeProgressPercent(mid, 10)).toBe(40);

    // Folder shrank after reading -> resume index clamps cleanly
    expect(getResumePageIndex(mid, 2)).toBe(1);

    const done: ReadingProgress = {
      folderId: "f1",
      lastPageIndex: 9,
      totalPages: 10,
      completed: true,
      updatedAtMs: 2000,
    };
    expect(getFolderReadingStatus(done, 10)).toBe("read");
    expect(getResumePageIndex(done, 10)).toBe(0);
    expect(computeProgressPercent(done, 10)).toBe(100);
  });

  it("finds previous and next readable sibling chapters while skipping empty folders", () => {
    const folders = [
      makeFolder("root", null, "Series", 0),
      makeFolder("ch1", "root", "Chapitre 1", 12),
      makeFolder("empty", "root", "Notes", 0),
      makeFolder("ch2", "root", "Chapitre 2", 15),
    ];
    const index = buildFolderIndex(folders);

    expect(findAdjacentReadableFolder(index, "ch1", -1)).toBeNull();
    expect(findAdjacentReadableFolder(index, "ch1", 1)?.id).toBe("ch2");
    expect(findAdjacentReadableFolder(index, "ch2", -1)?.id).toBe("ch1");
    expect(findAdjacentReadableFolder(index, "ch2", 1)).toBeNull();
  });
});
