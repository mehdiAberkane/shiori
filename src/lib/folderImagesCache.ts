import type { ImageEntry } from "../types/catalog";

export const DEFAULT_FOLDER_IMAGES_CACHE_CAPACITY = 32;

/**
 * Bounded LRU cache mapping `folderId -> ImageEntry[]` so revisiting a recently opened
 * folder renders its grid immediately without clearing or flashing a spinner (SHI-132).
 */
export class FolderImagesLruCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, ImageEntry[]>();

  constructor(maxEntries = DEFAULT_FOLDER_IMAGES_CACHE_CAPACITY) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get(folderId: string): ImageEntry[] | null {
    const existing = this.map.get(folderId);
    if (!existing) return null;
    // Refresh recency (LRU)
    this.map.delete(folderId);
    this.map.set(folderId, existing);
    return existing;
  }

  set(folderId: string, images: ImageEntry[]): void {
    if (this.map.has(folderId)) {
      this.map.delete(folderId);
    }
    this.map.set(folderId, images);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }

  delete(folderId: string): void {
    this.map.delete(folderId);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
