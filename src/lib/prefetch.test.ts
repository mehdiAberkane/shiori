import { describe, expect, it, vi } from "vitest";
import {
  ImagePrefetchCache,
  type PrefetchableImage,
  computePrefetchOrder,
} from "./prefetch";

describe("computePrefetchOrder", () => {
  it("prioritizes +1, +2, -1, then remaining ahead and behind indices", () => {
    expect(computePrefetchOrder(5, 20, 4, 2)).toEqual([6, 7, 4, 8, 9, 3]);
  });

  it("clamps cleanly at chapter boundaries", () => {
    expect(computePrefetchOrder(0, 4, 4, 2)).toEqual([1, 2, 3]);
    expect(computePrefetchOrder(3, 4, 4, 2)).toEqual([2, 1]);
    expect(computePrefetchOrder(0, 1, 4, 2)).toEqual([]);
    expect(computePrefetchOrder(-1, 5)).toEqual([]);
  });
});

describe("ImagePrefetchCache", () => {
  it("decodes new URLs, skips duplicates and evicts oldest entries beyond maxEntries", () => {
    const created: PrefetchableImage[] = [];
    const decodeSpy = vi.fn(() => Promise.resolve());

    const cache = new ImagePrefetchCache(3, () => {
      const fake: PrefetchableImage = {
        src: "",
        decode: decodeSpy,
      };
      created.push(fake);
      return fake;
    });

    cache.warm(["u1", "u2", "u3"]);
    expect(cache.size).toBe(3);
    expect(created).toHaveLength(3);
    expect(decodeSpy).toHaveBeenCalledTimes(3);

    // Touching u1 refreshes its recency; warming u4 should evict u2 (the LRU)
    cache.warm(["u1", "u4"]);
    expect(cache.size).toBe(3);
    expect(created).toHaveLength(4);
    expect(cache.has("u1")).toBe(true);
    expect(cache.has("u2")).toBe(false);
    expect(cache.has("u3")).toBe(true);
    expect(cache.has("u4")).toBe(true);
    // Evicted image src is cleared to release memory promptly
    expect(created[1].src).toBe("");

    cache.clear();
    expect(cache.size).toBe(0);
  });
});
