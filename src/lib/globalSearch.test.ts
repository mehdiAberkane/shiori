import { describe, expect, it } from "vitest";
import {
  type GlobalFolderItem,
  normalizeForSearch,
  rankGlobalFolders,
  scoreFuzzyMatch,
} from "./globalSearch";

describe("globalSearch ranking and performance (SHI-34)", () => {
  it("ranks exact > prefix > substring > fuzzy and ignores accents", () => {
    const exact = scoreFuzzyMatch(
      normalizeForSearch("Épopée"),
      normalizeForSearch("epopee"),
    );
    const prefix = scoreFuzzyMatch(
      normalizeForSearch("epop"),
      normalizeForSearch("Épopée Finale"),
    );
    const substring = scoreFuzzyMatch(
      normalizeForSearch("finale"),
      normalizeForSearch("Épopée Finale"),
    );
    const typo = scoreFuzzyMatch(
      normalizeForSearch("bersrk"),
      normalizeForSearch("Berserk"),
    );

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(typo);
    expect(typo).toBeGreaterThan(0);
  });

  it("places recent folders first when query is empty or tied", () => {
    const items: GlobalFolderItem[] = [
      {
        folderId: "f1",
        folderName: "Alpha",
        relativePath: "Alpha",
        libraryId: "l1",
        libraryName: "Mangas",
        imageCount: 10,
        subfolderCount: 0,
      },
      {
        folderId: "f2",
        folderName: "Beta",
        relativePath: "Beta",
        libraryId: "l1",
        libraryName: "Mangas",
        imageCount: 10,
        subfolderCount: 0,
      },
      {
        folderId: "f3",
        folderName: "Gamma",
        relativePath: "Gamma",
        libraryId: "l2",
        libraryName: "Comics",
        imageCount: 10,
        subfolderCount: 0,
      },
    ];

    const emptyQuery = rankGlobalFolders(items, "", ["f3", "f2"], 10);
    expect(emptyQuery[0].item.folderId).toBe("f3");
    expect(emptyQuery[1].item.folderId).toBe("f2");
  });

  it("searches smoothly across 50,000 simulated folders", () => {
    const items: GlobalFolderItem[] = new Array(50_000);
    for (let i = 0; i < 50_000; i++) {
      const name = i === 42_123 ? "Vagabond Tome 12" : `Serie ${i} Chapitre ${i % 100}`;
      items[i] = {
        folderId: `fld_${i}`,
        folderName: name,
        relativePath: `Lib/${name}`,
        libraryId: `lib_${i % 5}`,
        libraryName: `Bibliothèque ${i % 5}`,
        imageCount: 20,
        subfolderCount: 0,
        normName: normalizeForSearch(name),
        normPath: normalizeForSearch(`Lib/${name}`),
      };
    }

    const start = performance.now();
    const results = rankGlobalFolders(items, "vagabond", [], 20);
    const elapsedMs = performance.now() - start;

    expect(results.length).toBeGreaterThan(0);
    expect(results[0].item.folderId).toBe("fld_42123");
    expect(elapsedMs).toBeLessThan(600);
  });
});
