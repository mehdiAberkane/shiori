import { describe, expect, it } from "vitest";
import type { FolderEntry } from "../types/catalog";
import {
  buildFolderIndex,
  computeVirtualWindow,
  getAdjacentFolder,
  getBreadcrumb,
  getVisibleFolders,
} from "./explorer";

function makeFolder(overrides: Partial<FolderEntry> & { id: string; name: string }): FolderEntry {
  return {
    libraryId: "lib_1",
    parentId: "root",
    relativePath: overrides.name,
    imageCount: 0,
    subfolderCount: 0,
    totalImageCount: 0,
    coverImageId: null,
    ...overrides,
  };
}

describe("explorer logic", () => {
  const sampleFolders: FolderEntry[] = [
    makeFolder({
      id: "root",
      parentId: null,
      name: "Mangas",
      relativePath: "",
      subfolderCount: 2,
      totalImageCount: 45,
    }),
    makeFolder({
      id: "series_op",
      parentId: "root",
      name: "One Piece",
      relativePath: "One Piece",
      subfolderCount: 3,
      totalImageCount: 30,
    }),
    makeFolder({
      id: "series_ber",
      parentId: "root",
      name: "Berserk",
      relativePath: "Berserk",
      subfolderCount: 1,
      totalImageCount: 15,
    }),
    makeFolder({
      id: "ch10",
      parentId: "series_op",
      name: "Chapitre 10",
      relativePath: "One Piece/Chapitre 10",
      imageCount: 18,
      totalImageCount: 18,
    }),
    makeFolder({
      id: "ch2",
      parentId: "series_op",
      name: "Chapitre 2",
      relativePath: "One Piece/Chapitre 2",
      imageCount: 12,
      totalImageCount: 12,
    }),
    makeFolder({
      id: "arc_or",
      parentId: "series_ber",
      name: "Arc Âge d'Or",
      relativePath: "Berserk/Arc Âge d'Or",
      imageCount: 15,
      totalImageCount: 15,
    }),
  ];

  it("builds breadcrumbs and navigates siblings in natural order", () => {
    const index = buildFolderIndex(sampleFolders);

    const trail = getBreadcrumb(index, "ch10").map((f) => f.name);
    expect(trail).toEqual(["Mangas", "One Piece", "Chapitre 10"]);

    expect(getAdjacentFolder(index, "ch2", 1)?.id).toBe("ch10");
    expect(getAdjacentFolder(index, "ch10", -1)?.id).toBe("ch2");
    expect(getAdjacentFolder(index, "ch2", -1)).toBeNull();
    expect(getAdjacentFolder(index, "root", 1)).toBeNull();
  });

  it("filters accents-insensitively across the whole library and sorts by pages or name", () => {
    const index = buildFolderIndex(sampleFolders);

    // Accent-insensitive multi-token search
    const searchHits = getVisibleFolders(index, "root", "age dor", "natural", "asc");
    expect(searchHits.map((f) => f.id)).toEqual(["arc_or"]);

    // Natural sort inside One Piece: Chapitre 2 before Chapitre 10
    const natural = getVisibleFolders(index, "series_op", "", "natural", "asc");
    expect(natural.map((f) => f.name)).toEqual(["Chapitre 2", "Chapitre 10"]);

    // Sort by page count descending: Chapitre 10 (18) before Chapitre 2 (12)
    const byPagesDesc = getVisibleFolders(index, "series_op", "", "pages", "desc");
    expect(byPagesDesc.map((f) => f.name)).toEqual(["Chapitre 10", "Chapitre 2"]);
  });

  it("sorts folders by addedAtMs ascending/descending with natural tie-breaking (SHI-13)", () => {
    const datedFolders: FolderEntry[] = [
      makeFolder({ id: "root", parentId: null, name: "Root", relativePath: "" }),
      makeFolder({ id: "a", name: "Chapitre 10", addedAtMs: 2_000 }),
      makeFolder({ id: "b", name: "Chapitre 2", addedAtMs: 2_000 }),
      makeFolder({ id: "c", name: "Chapitre 1", addedAtMs: 1_000 }),
      makeFolder({ id: "d", name: "Chapitre 3", addedAtMs: 3_000 }),
    ];
    const index = buildFolderIndex(datedFolders);

    expect(
      getVisibleFolders(index, "root", "", "added", "asc").map((f) => f.id),
    ).toEqual(["c", "b", "a", "d"]);
    expect(
      getVisibleFolders(index, "root", "", "added", "desc").map((f) => f.id),
    ).toEqual(["d", "a", "b", "c"]);
  });

  it("computes tight virtual windows and handles 3000 folders smoothly", () => {
    const large: FolderEntry[] = [
      makeFolder({
        id: "root",
        parentId: null,
        name: "Grosse Collection",
        relativePath: "",
        subfolderCount: 3000,
        totalImageCount: 60000,
      }),
    ];
    for (let i = 1; i <= 3000; i++) {
      large.push(
        makeFolder({
          id: `fld_${i}`,
          parentId: "root",
          name: `Chapitre ${i}`,
          relativePath: `Chapitre ${i}`,
          imageCount: 20,
          totalImageCount: 20,
        }),
      );
    }

    const index = buildFolderIndex(large);
    const visible = getVisibleFolders(index, "root", "", "natural", "asc");
    expect(visible).toHaveLength(3000);
    expect(visible[1].name).toBe("Chapitre 2");
    expect(visible[9].name).toBe("Chapitre 10");

    const win = computeVirtualWindow({
      itemCount: visible.length,
      columns: 5,
      rowHeight: 280,
      viewportHeight: 840,
      scrollTop: 2800,
      overscanRows: 2,
    });
    expect(win.totalRows).toBe(600);
    expect(win.endIndex - win.startIndex).toBeLessThanOrEqual(40);
    expect(win.offsetY).toBe(win.startRow * 280);
  });
});
