import { describe, expect, it } from "vitest";
import type { ImageEntry } from "../types/catalog";
import { FolderImagesLruCache } from "./folderImagesCache";

function makeImg(id: string): ImageEntry {
  return {
    id,
    name: `${id}.png`,
    extension: "png",
    sizeBytes: 1000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  };
}

describe("FolderImagesLruCache (SHI-132)", () => {
  it("stores, refreshes recency on get, evicts least-recently-used entries and clears", () => {
    const cache = new FolderImagesLruCache(2);
    cache.set("f1", [makeImg("1")]);
    cache.set("f2", [makeImg("2")]);
    expect(cache.size).toBe(2);

    // Touch f1 so f2 becomes the oldest
    expect(cache.get("f1")?.[0].id).toBe("1");

    // Adding f3 evicts f2, keeping f1 and f3
    cache.set("f3", [makeImg("3")]);
    expect(cache.size).toBe(2);
    expect(cache.get("f2")).toBeNull();
    expect(cache.get("f1")?.[0].id).toBe("1");
    expect(cache.get("f3")?.[0].id).toBe("3");

    cache.delete("f1");
    expect(cache.get("f1")).toBeNull();

    cache.clear();
    expect(cache.size).toBe(0);
  });
});
