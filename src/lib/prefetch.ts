export interface PrefetchableImage {
  src: string;
  decoding?: string;
  decode?: () => Promise<void>;
}

export type ImageFactory = () => PrefetchableImage;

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
    if (idx >= 0 && idx < totalCount && idx !== currentIndex && !order.includes(idx)) {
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

/**
 * Bounded LRU in-memory image prefetch cache that triggers asynchronous `decode()`
 * so the next pages are already decoded in RAM/GPU before the user turns the page.
 */
export class ImagePrefetchCache {
  private readonly maxEntries: number;
  private readonly factory: ImageFactory;
  private readonly entries = new Map<string, PrefetchableImage>();

  constructor(maxEntries = 10, factory: ImageFactory = defaultImageFactory) {
    this.maxEntries = Math.max(1, maxEntries);
    this.factory = factory;
  }

  get size(): number {
    return this.entries.size;
  }

  has(url: string): boolean {
    return this.entries.has(url);
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }

  warm(urls: readonly string[]): void {
    for (const url of urls) {
      if (!url) continue;

      const existing = this.entries.get(url);
      if (existing) {
        // Refresh LRU recency
        this.entries.delete(url);
        this.entries.set(url, existing);
        continue;
      }

      const img = this.factory();
      img.decoding = "async";
      img.src = url;
      if (typeof img.decode === "function") {
        void img.decode().catch(() => {
          // Ignore decode rejections for aborted/unmounted images
        });
      }
      this.entries.set(url, img);

      while (this.entries.size > this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        const evicted = this.entries.get(oldestKey);
        if (evicted) {
          evicted.src = "";
        }
        this.entries.delete(oldestKey);
      }
    }
  }

  clear(): void {
    for (const img of this.entries.values()) {
      img.src = "";
    }
    this.entries.clear();
  }
}
