import { describe, expect, it } from "vitest";
import type { FolderEntry, ReadingProgress } from "../types/catalog";
import {
  buildReadStatusUndoBatch,
  buildSeriesList,
  detectMissingChapterNumbers,
  extractChapterNumber,
  formatMissingChaptersList,
} from "./series";

function makeFolder(
  overrides: Partial<FolderEntry> & { id: string; name: string },
): FolderEntry {
  return {
    libraryId: "lib_1",
    parentId: null,
    relativePath: overrides.name,
    imageCount: 0,
    subfolderCount: 0,
    totalImageCount: 0,
    coverImageId: null,
    ...overrides,
  };
}

describe("series aggregation (SHI-64)", () => {
  it("computes 12 / 40 progress and selects chapter 13 as nextChapter", () => {
    const root = makeFolder({
      id: "fld_root",
      name: "Mangas",
      parentId: null,
      relativePath: "",
      subfolderCount: 1,
      totalImageCount: 800,
    });
    const seriesFolder = makeFolder({
      id: "fld_berserk",
      name: "Berserk",
      parentId: "fld_root",
      relativePath: "Berserk",
      subfolderCount: 40,
      totalImageCount: 800,
      coverImageId: "img_cover_1",
    });

    const chapters: FolderEntry[] = Array.from({ length: 40 }, (_, idx) =>
      makeFolder({
        id: `fld_ch_${idx + 1}`,
        name: `Chapitre ${idx + 1}`,
        parentId: "fld_berserk",
        relativePath: `Berserk/Chapitre ${idx + 1}`,
        imageCount: 20,
        totalImageCount: 20,
        coverImageId: `img_${idx + 1}`,
      }),
    );

    const progress: Record<string, ReadingProgress> = {};
    for (let i = 1; i <= 12; i++) {
      progress[`fld_ch_${i}`] = {
        folderId: `fld_ch_${i}`,
        lastPageIndex: 19,
        totalPages: 20,
        completed: true,
        updatedAtMs: 1_700_000_000_000 + i,
      };
    }

    const list = buildSeriesList([root, seriesFolder, ...chapters], progress);
    expect(list).toHaveLength(1);
    expect(list[0].folder.name).toBe("Berserk");
    expect(list[0].readCount).toBe(12);
    expect(list[0].totalChapters).toBe(40);
    expect(list[0].progressPercent).toBe(30);
    expect(list[0].isCompleted).toBe(false);
    expect(list[0].nextChapter?.id).toBe("fld_ch_13");
  });

  it("prefers the most recently in-progress chapter as nextChapter", () => {
    const root = makeFolder({ id: "root", name: "Root", relativePath: "" });
    const s = makeFolder({ id: "s1", name: "One Piece", parentId: "root" });
    const c1 = makeFolder({
      id: "c1",
      name: "Ch 1",
      parentId: "s1",
      imageCount: 15,
    });
    const c2 = makeFolder({
      id: "c2",
      name: "Ch 2",
      parentId: "s1",
      imageCount: 15,
    });

    const progress: Record<string, ReadingProgress> = {
      c2: {
        folderId: "c2",
        lastPageIndex: 5,
        totalPages: 15,
        completed: false,
        updatedAtMs: 2_000,
      },
    };

    const list = buildSeriesList([root, s, c1, c2], progress);
    expect(list[0].nextChapter?.id).toBe("c2");
    expect(list[0].inProgressCount).toBe(1);
  });

  it("captures an accurate undo batch for bulk read/unread changes", () => {
    const c1 = makeFolder({ id: "c1", name: "Ch 1", imageCount: 18 });
    const c2 = makeFolder({ id: "c2", name: "Ch 2", imageCount: 22 });
    const batch = buildReadStatusUndoBatch("Berserk", [c1, c2], {
      c1: {
        folderId: "c1",
        lastPageIndex: 17,
        totalPages: 18,
        completed: true,
        updatedAtMs: 1_000,
      },
    });
    expect(batch.label).toBe("Berserk");
    expect(batch.entries).toEqual([
      { folderId: "c1", totalPages: 18, wasRead: true },
      { folderId: "c2", totalPages: 22, wasRead: false },
    ]);
  });

  it("extracts chapter numbers and detects numbering gaps cleanly (SHI-125)", () => {
    expect(extractChapterNumber("Chapitre 42")).toBe(42);
    expect(extractChapterNumber("Tome 3 - Ch. 025")).toBe(25);
    expect(extractChapterNumber("[Team] One Piece c12.5 (2024).cbz")).toBe(
      12.5,
    );
    expect(extractChapterNumber("Volume 07.cbr")).toBe(7);
    expect(extractChapterNumber("Bonus sans numero")).toBeNull();

    // Chapters 1..40 and 42 -> missing [41]
    const chapters = [
      ...Array.from({ length: 40 }, (_, i) =>
        makeFolder({
          id: `ch_${i + 1}`,
          name: `Chapitre ${i + 1}`,
          imageCount: 15,
        }),
      ),
      makeFolder({ id: "ch_12_5", name: "Chapitre 12.5", imageCount: 8 }),
      makeFolder({ id: "ch_42", name: "Chapitre 42", imageCount: 15 }),
    ];
    expect(detectMissingChapterNumbers(chapters)).toEqual([41]);

    // Multiple gaps with range compression
    const gapped = [1, 2, 6, 7, 10].map((n) =>
      makeFolder({ id: `g_${n}`, name: `Ch ${n}`, imageCount: 10 }),
    );
    const missing = detectMissingChapterNumbers(gapped);
    expect(missing).toEqual([3, 4, 5, 8, 9]);
    expect(formatMissingChaptersList(missing)).toBe("3-5, 8, 9");
  });
});
