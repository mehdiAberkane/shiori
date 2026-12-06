import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PREFETCH_MEMORY_BUDGET_BYTES,
  ImagePrefetchCache,
  type PrefetchableImage,
  computePrefetchOrder,
  estimateDecodedImageBytes,
} from "./prefetch";

const MIB = 1024 * 1024;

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

describe("estimateDecodedImageBytes", () => {
  it("computes exact RGBA width*height*4 when dimensions are known and falls back safely", () => {
    // 4000 x 6000 x 4 = 96,000,000 bytes (~91.55 MiB)
    expect(estimateDecodedImageBytes(4000, 6000)).toBe(96_000_000);
    expect(estimateDecodedImageBytes(null, null, 2 * MIB)).toBe(12 * MIB);
    expect(estimateDecodedImageBytes(null, null, 100_000)).toBe(4 * MIB);
  });
});

describe("ImagePrefetchCache", () => {
  it("enforces decoded RGBA memory budget, skips animated GIFs, and releases evicted images", () => {
    const created: PrefetchableImage[] = [];
    const decodeSpy = vi.fn(() => Promise.resolve());

    // 160 MiB budget with 96 MiB heavy PNG pages (4000x6000) -> at most 1 page fits
    const cache = new ImagePrefetchCache(
      DEFAULT_PREFETCH_MEMORY_BUDGET_BYTES,
      () => {
        const fake: PrefetchableImage = {
          src: "",
          decode: decodeSpy,
        };
        created.push(fake);
        return fake;
      },
    );

    cache.syncWindow([
      { url: "p1", estimatedBytes: 96 * MIB },
      { url: "p2-gif", estimatedBytes: 12 * MIB, isAnimatedGif: true },
      { url: "p3", estimatedBytes: 96 * MIB },
      { url: "p4", estimatedBytes: 40 * MIB },
    ]);

    // p1 (96 MiB) + p4 (40 MiB) = 136 MiB <= 160 MiB; p2-gif skipped; p3 (96 MiB) exceeds budget
    expect(cache.keys()).toEqual(["p1", "p4"]);
    expect(cache.usedBytes).toBe(136 * MIB);
    expect(cache.usedBytes).toBeLessThanOrEqual(cache.budgetBytes);
    expect(cache.has("p2-gif")).toBe(false);
    expect(cache.has("p3")).toBe(false);
    expect(decodeSpy).toHaveBeenCalledTimes(2);

    // Turning pages rapidly cancels/releases p1 and p4 and prefetches the new window
    cache.syncWindow([{ url: "p10", estimatedBytes: 40 * MIB }]);
    expect(cache.keys()).toEqual(["p10"]);
    expect(cache.usedBytes).toBe(40 * MIB);
    expect(created[0].src).toBe("");
    expect(created[1].src).toBe("");

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.usedBytes).toBe(0);
  });

  it("cancels in-flight decodes when evicted before decode resolves", async () => {
    let resolveDecode!: () => void;
    const created: PrefetchableImage[] = [];

    const cache = new ImagePrefetchCache(64 * MIB, () => {
      const fake: PrefetchableImage = {
        src: "",
        decode: () =>
          new Promise<void>((resolve) => {
            resolveDecode = resolve;
          }),
      };
      created.push(fake);
      return fake;
    });

    cache.syncWindow([{ url: "stale-page", estimatedBytes: 32 * MIB }]);
    expect(cache.has("stale-page")).toBe(true);
    expect(cache.isDecoded("stale-page")).toBe(false);

    // User jumps away before decode finishes -> src cleared immediately
    cache.syncWindow([]);
    expect(cache.size).toBe(0);
    expect(created[0].src).toBe("");

    // Late resolution must not resurrect the stale entry
    resolveDecode();
    await Promise.resolve();
    expect(cache.has("stale-page")).toBe(false);
  });

  it("decodes target page via ensureDecoded and resolves immediately on cache hit", async () => {
    const decodeSpy = vi.fn(() => Promise.resolve());
    const cache = new ImagePrefetchCache(64 * MIB, () => ({
      src: "",
      decode: decodeSpy,
    }));

    await cache.ensureDecoded("page-1", 20 * MIB);
    expect(cache.isDecoded("page-1")).toBe(true);
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    // Second call hits decoded cache with zero extra decode
    await cache.ensureDecoded("page-1", 20 * MIB);
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    // Animated GIF decodes without staying pinned in the prefetch cache
    await cache.ensureDecoded("anim-1.gif", 10 * MIB, true);
    expect(cache.has("anim-1.gif")).toBe(false);
    expect(decodeSpy).toHaveBeenCalledTimes(2);
  });
});
