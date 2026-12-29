import type { FolderEntry, FolderMetadata, ImageEntry } from "../types/catalog";

export const HOVER_SCRUB_FRACTIONS = [0, 0.25, 0.5, 0.75] as const;
export const HOVER_SCRUB_DWELL_MS = 180;

export interface MosaicCoverItem {
  imageId: string;
  version?: string | null;
  name: string;
}

/**
 * Maps a horizontal pointer position inside a folder cover to one of 4 scrub
 * slots: 0 (0%), 1 (25%), 2 (50%), 3 (75%) (SHI-158).
 */
export function computeHoverScrubSlot(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
): number {
  if (!Number.isFinite(rectWidth) || rectWidth <= 0) {
    return 0;
  }
  const ratio = Math.max(0, Math.min(0.9999, (clientX - rectLeft) / rectWidth));
  return Math.min(
    HOVER_SCRUB_FRACTIONS.length - 1,
    Math.floor(ratio * HOVER_SCRUB_FRACTIONS.length),
  );
}

/**
 * Picks up to 4 sample images at 0%, 25%, 50% and 75% of a folder's pages (SHI-158).
 */
export function pickHoverScrubSamples(
  images: readonly ImageEntry[],
): ImageEntry[] {
  const len = images.length;
  if (len === 0) {
    return [];
  }
  return HOVER_SCRUB_FRACTIONS.map((frac) => {
    const idx = Math.min(len - 1, Math.floor(frac * (len - 1)));
    return images[idx];
  });
}

/**
 * Builds up to 4 child covers for every container folder (`subfolderCount > 0`),
 * skipping folders that already have an explicit user-chosen custom cover (SHI-158).
 */
export function buildSubfolderMosaicCovers(
  allFolders: readonly FolderEntry[],
  metadataByFolder?: Readonly<Record<string, FolderMetadata>>,
): Map<string, MosaicCoverItem[]> {
  const childrenByParent = new Map<string, FolderEntry[]>();
  for (const folder of allFolders) {
    if (folder.parentId) {
      const list = childrenByParent.get(folder.parentId);
      if (list) {
        list.push(folder);
      } else {
        childrenByParent.set(folder.parentId, [folder]);
      }
    }
  }

  const result = new Map<string, MosaicCoverItem[]>();
  for (const folder of allFolders) {
    if (folder.subfolderCount <= 0) continue;
    if (metadataByFolder?.[folder.id]?.customCoverImageId) continue;
    const children = childrenByParent.get(folder.id);
    if (!children || children.length < 2) continue;

    const covers: MosaicCoverItem[] = [];
    const seenIds = new Set<string>();
    for (const child of children) {
      if (!child.coverImageId || seenIds.has(child.coverImageId)) continue;
      seenIds.add(child.coverImageId);
      covers.push({
        imageId: child.coverImageId,
        version: child.coverVersion,
        name: child.name,
      });
      if (covers.length >= 4) break;
    }
    if (covers.length >= 2) {
      result.set(folder.id, covers);
    }
  }
  return result;
}

const MAX_PREVIEW_CACHE_ENTRIES = 120;
const folderSamplesCache = new Map<string, ImageEntry[]>();

export function getCachedFolderScrubSamples(
  folderId: string,
): ImageEntry[] | undefined {
  return folderSamplesCache.get(folderId);
}

export function setCachedFolderScrubSamples(
  folderId: string,
  samples: ImageEntry[],
): void {
  if (folderSamplesCache.has(folderId)) {
    folderSamplesCache.delete(folderId);
  }
  folderSamplesCache.set(folderId, samples);
  while (folderSamplesCache.size > MAX_PREVIEW_CACHE_ENTRIES) {
    const oldestKey = folderSamplesCache.keys().next().value;
    if (oldestKey === undefined) break;
    folderSamplesCache.delete(oldestKey);
  }
}

export function clearFolderScrubCache(): void {
  folderSamplesCache.clear();
}
