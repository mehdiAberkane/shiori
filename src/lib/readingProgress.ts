import type { FolderEntry, ReadingProgress, ReadingStatus } from "../types/catalog";
import type { FolderIndex } from "./explorer";

/**
 * Computes the reading status for a folder containing `imageCount` images:
 * - `"read"` when `progress.completed` is true (last page reached or marked read)
 * - `"in_progress"` when progress exists and is not completed
 * - `"unread"` otherwise
 */
export function getFolderReadingStatus(
  progress: ReadingProgress | undefined,
  imageCount: number,
): ReadingStatus {
  if (imageCount <= 0 || !progress) {
    return "unread";
  }
  if (progress.completed) {
    return "read";
  }
  return "in_progress";
}

/**
 * Computes the 0-based page index to resume at when opening a chapter.
 * - If `"in_progress"`, resumes at `lastPageIndex` clamped to `[0, imageCount - 1]`.
 * - If `"unread"` or `"read"`, starts from page 0 (for reading or re-reading).
 */
export function getResumePageIndex(
  progress: ReadingProgress | undefined,
  imageCount: number,
): number {
  if (imageCount <= 0 || !progress || progress.completed) {
    return 0;
  }
  return Math.max(0, Math.min(progress.lastPageIndex, imageCount - 1));
}

/**
 * Returns a percentage in `[0, 100]` representing reading progress for a chapter.
 */
export function computeProgressPercent(
  progress: ReadingProgress | undefined,
  imageCount: number,
): number {
  if (imageCount <= 0 || !progress) {
    return 0;
  }
  if (progress.completed) {
    return 100;
  }
  const page = Math.max(0, Math.min(progress.lastPageIndex, imageCount - 1));
  return Math.round(((page + 1) / imageCount) * 100);
}

/**
 * Finds the nearest sibling folder in `direction` (`-1` = previous, `1` = next)
 * that directly contains readable pages (`imageCount > 0`).
 */
export function findAdjacentReadableFolder(
  index: FolderIndex,
  currentFolderId: string | null,
  direction: -1 | 1,
): FolderEntry | null {
  if (!currentFolderId) {
    return null;
  }
  const current = index.byId.get(currentFolderId);
  if (!current || !current.parentId) {
    return null;
  }
  const siblings = index.childrenByParent.get(current.parentId) ?? [];
  const pos = siblings.findIndex((f) => f.id === currentFolderId);
  if (pos < 0) {
    return null;
  }

  for (let i = pos + direction; i >= 0 && i < siblings.length; i += direction) {
    if (siblings[i].imageCount > 0) {
      return siblings[i];
    }
  }
  return null;
}
