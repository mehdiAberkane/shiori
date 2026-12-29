export interface PrefetchableImage {
  src: string;
  decoding?: string;
  fetchPriority?: string;
  decode?: () => Promise<void>;
}

export type ImageFactory = () => PrefetchableImage;

export interface PrefetchCandidate {
  url: string;
  estimatedBytes: number;
  isAnimatedGif?: boolean;
}

/** Default decoded RGBA memory budget for viewer prefetching (160 MiB). */
export const DEFAULT_PREFETCH_MEMORY_BUDGET_BYTES = 160 * 1024 * 1024;
const FALLBACK_MIN_DECODED_BYTES = 4 * 1024 * 1024;

/**
 * Estimates uncompressed RGBA decoded memory (`width * height * 4`) for an image,
 * falling back to a conservative estimate from compressed byte size when dimensions
 * are not yet known.
 */
export function estimateDecodedImageBytes(
  width: number | null,
  height: number | null,
  sizeBytes = 0,
): number {
  if (width !== null && height !== null && width > 0 && height > 0) {
    return width * height * 4;
  }
  return Math.max(FALLBACK_MIN_DECODED_BYTES, sizeBytes * 6);
}

/**
 * Computes ordered indices to prefetch around `currentIndex`, prioritizing the
 * immediately following pages (+1, +2), then previous (-1), then remaining ahead/behind.
 */
export function computePrefetchOrder(
  currentIndex: number,
  totalCount: number,
  ahead = 4,
  behind = 2,
): number[] {
  if (totalCount <= 0 || currentIndex < 0 || currentIndex >= totalCount) {
    return [];
  }

  const order: number[] = [];
  const pushIfValid = (idx: number) => {
    if (
      idx >= 0 &&
      idx < totalCount &&
      idx !== currentIndex &&
      !order.includes(idx)
    ) {
      order.push(idx);
    }
  };

  pushIfValid(currentIndex + 1);
  pushIfValid(currentIndex + 2);
  pushIfValid(currentIndex - 1);

  for (let offset = 3; offset <= ahead; offset++) {
    pushIfValid(currentIndex + offset);
  }
  for (let offset = 2; offset <= behind; offset++) {
    pushIfValid(currentIndex - offset);
  }

  return order;
}

function defaultImageFactory(): PrefetchableImage {
  return new Image();
}

interface CacheRecord {
  img: PrefetchableImage;
  bytes: number;
  decoded: boolean;
  decodePromise: Promise<void>;
  cancelled: boolean;
}

/**
 * Memory-bounded, cancellation-aware image prefetch cache that decodes upcoming
 * pages off-screen via `img.decode()`, enforces a decoded RGBA memory budget
 * (`width * height * 4`), skips neighboring animated GIFs, and releases evicted
 * or out-of-window images (`img.src = ""`).
 */
export class ImagePrefetchCache {
  private readonly maxMemoryBytes: number;
  private readonly factory: ImageFactory;
  private readonly entries = new Map<string, CacheRecord>();
  private currentBytes = 0;

  constructor(
    maxMemoryBytes = DEFAULT_PREFETCH_MEMORY_BUDGET_BYTES,
    factory: ImageFactory = defaultImageFactory,
  ) {
    this.maxMemoryBytes = Math.max(1, maxMemoryBytes);
    this.factory = factory;
  }

  get size(): number {
    return this.entries.size;
  }

  get usedBytes(): number {
    return this.currentBytes;
  }

  get budgetBytes(): number {
    return this.maxMemoryBytes;
  }

  has(url: string): boolean {
    return this.entries.has(url);
  }

  isDecoded(url: string): boolean {
    return this.entries.get(url)?.decoded === true;
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }

  /**
   * Synchronizes the prefetch cache with the active window of `candidates`:
   * 1. Immediately cancels and releases (`src = ""`) any previously prefetched URL
   *    that is no longer in the active window (stale pages after rapid turning).
   * 2. Skips animated GIF neighbors so only one animated GIF plays at a time.
   * 3. Prefetches remaining candidates in priority order within `maxMemoryBytes`.
   */
  syncWindow(candidates: readonly PrefetchCandidate[]): void {
    const wantedUrls = new Set<string>();
    for (const candidate of candidates) {
      if (candidate.url && !candidate.isAnimatedGif) {
        wantedUrls.add(candidate.url);
      }
    }

    // Cancel & release any cached page that left the active window
    for (const [url] of [...this.entries]) {
      if (!wantedUrls.has(url)) {
        this.releaseEntry(url);
      }
    }

    for (const candidate of candidates) {
      if (!candidate.url || candidate.isAnimatedGif) {
        continue;
      }

      const existing = this.entries.get(candidate.url);
      if (existing) {
        // Refresh LRU recency
        this.entries.delete(candidate.url);
        this.entries.set(candidate.url, existing);
        continue;
      }

      const cost = Math.max(1, candidate.estimatedBytes);
      // Do not prefetch a single neighbor larger than the entire budget
      if (cost > this.maxMemoryBytes) {
        continue;
      }

      // If adding this candidate would exceed the budget, stop (higher-priority items are already kept)
      if (this.currentBytes + cost > this.maxMemoryBytes) {
        continue;
      }

      this.startDecodeEntry(candidate.url, cost, "low");
    }
  }

  /**
   * Ensures `url` is decoded before display. If already decoded in the prefetch cache,
   * resolves immediately; otherwise decodes off-screen via `new Image()` + `img.decode()`.
   */
  ensureDecoded(url: string, estimatedBytes: number, isAnimatedGif = false): Promise<void> {
    if (!url) {
      return Promise.resolve();
    }

    const existing = this.entries.get(url);
    if (existing) {
      this.entries.delete(url);
      this.entries.set(url, existing);
      return existing.decoded ? Promise.resolve() : existing.decodePromise;
    }

    // For animated GIFs or oversized images, decode directly without keeping them pinned in prefetch cache
    const cost = Math.max(1, estimatedBytes);
    if (isAnimatedGif || cost > this.maxMemoryBytes) {
      const img = this.factory();
      img.decoding = "async";
      img.fetchPriority = "high";
      img.src = url;
      if (typeof img.decode === "function") {
        return img.decode().catch(() => {
          // Allow fallback rendering if browser rejects decode()
        });
      }
      return Promise.resolve();
    }

    // Evict oldest entries if needed to make room for the actively displayed page
    while (this.currentBytes + cost > this.maxMemoryBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.releaseEntry(oldestKey);
    }

    const record = this.startDecodeEntry(url, cost, "high");
    return record.decodePromise;
  }

  clear(): void {
    for (const url of [...this.entries.keys()]) {
      this.releaseEntry(url);
    }
  }

  private startDecodeEntry(
    url: string,
    bytes: number,
    priority: "high" | "low" = "low",
  ): CacheRecord {
    const img = this.factory();
    img.decoding = "async";
    img.fetchPriority = priority;
    img.src = url;

    const record: CacheRecord = {
      img,
      bytes,
      decoded: typeof img.decode !== "function",
      decodePromise: Promise.resolve(),
      cancelled: false,
    };

    if (typeof img.decode === "function") {
      record.decodePromise = img
        .decode()
        .then(() => {
          if (!record.cancelled) {
            record.decoded = true;
          }
        })
        .catch(() => {
          // Ignore decode rejections for aborted/unmounted images
        });
    }

    this.entries.set(url, record);
    this.currentBytes += bytes;
    return record;
  }

  private releaseEntry(url: string): void {
    const entry = this.entries.get(url);
    if (!entry) {
      return;
    }
    entry.cancelled = true;
    entry.img.src = "";
    this.currentBytes = Math.max(0, this.currentBytes - entry.bytes);
    this.entries.delete(url);
  }
}
