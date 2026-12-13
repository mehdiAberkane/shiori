import { describe, expect, it } from "vitest";
import type {
  FolderEntry,
  FolderMetadata,
  ReadingProgress,
} from "../types/catalog";
import {
  EMPTY_FOLDER_FILTER,
  applyCombinedFolderFilter,
  loadSavedFilters,
  saveSavedFilters,
  upsertSavedFilter,
} from "./folderFilters";

describe("combined and saved folder filters (SHI-66)", () => {
  it("filters 10,000 folders by 'tag X + rating >= 4 + unread' accurately and without visible latency", () => {
    const now = 1_750_000_000_000;
    const folders: FolderEntry[] = [];
    const progress: Record<string, ReadingProgress> = {};
    const metadata: Record<string, FolderMetadata> = {};

    for (let i = 0; i < 10_000; i++) {
      const id = `fld_${i}`;
      folders.push({
        id,
        libraryId: "lib_1",
        parentId: "root",
        name: `Chapitre ${i}`,
        relativePath: `S/Chapitre ${i}`,
        imageCount: 20,
        subfolderCount: 0,
        totalImageCount: 20,
        coverImageId: null,
        addedAtMs: now - (i % 60) * 86_400_000,
      });
      if (i % 10 === 0) {
        metadata[id] = {
          folderId: id,
          favorite: i % 20 === 0,
          tags: i % 50 === 0 ? ["Seinen", "Action"] : ["Action"],
          rating: i % 100 === 0 ? 5 : i % 50 === 0 ? 4 : 3,
          updatedAtMs: now,
        };
      }
      if (i % 200 === 0) {
        progress[id] = {
          folderId: id,
          lastPageIndex: 19,
          totalPages: 20,
          completed: true,
          updatedAtMs: now,
        };
      }
    }

    const start = performance.now();
    const matched = applyCombinedFolderFilter(
      folders,
      {
        ...EMPTY_FOLDER_FILTER,
        status: "unread",
        tags: ["Seinen"],
        minRating: 4,
      },
      progress,
      metadata,
      now,
    );
    const elapsedMs = performance.now() - start;

    // Multiples of 50 (200 total) minus multiples of 200 (50 read) = 150 unread folders with Seinen & rating >= 4
    expect(matched).toHaveLength(150);
    expect(matched.every((f) => metadata[f.id]?.tags.includes("Seinen"))).toBe(
      true,
    );
    expect(matched.every((f) => (metadata[f.id]?.rating ?? 0) >= 4)).toBe(true);
    expect(matched.every((f) => !progress[f.id])).toBe(true);
    expect(elapsedMs).toBeLessThan(150);
  });

  it("persists and restores saved filters across restarts", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const list = upsertSavedFilter([], "Non lus bien notés", {
      status: "unread",
      tags: ["Seinen"],
      minRating: 4,
      favoritesOnly: true,
      addedWithinDays: 30,
    });
    saveSavedFilters(list, fakeStorage);

    const reloaded = loadSavedFilters(fakeStorage);
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].name).toBe("Non lus bien notés");
    expect(reloaded[0].criteria).toEqual({
      status: "unread",
      tags: ["Seinen"],
      minRating: 4,
      favoritesOnly: true,
      addedWithinDays: 30,
    });
  });
});
