/**
 * Pure helpers for the manually-ordered "Read Next" queue (SHI-126).
 */

export const MAX_READING_QUEUE_ITEMS = 500;

/**
 * Appends `folderIds` to the end of `queue` without duplicating existing entries.
 */
export function enqueueFolders(
  queue: readonly string[],
  folderIds: readonly string[],
): string[] {
  const seen = new Set(queue);
  const next = [...queue];
  for (const id of folderIds) {
    if (!id || seen.has(id)) continue;
    if (next.length >= MAX_READING_QUEUE_ITEMS) break;
    seen.add(id);
    next.push(id);
  }
  return next;
}

/**
 * Removes `folderId` from `queue`, returning the same reference if not present.
 */
export function removeFromQueue(
  queue: readonly string[],
  folderId: string,
): string[] {
  if (!queue.includes(folderId)) {
    return [...queue];
  }
  return queue.filter((id) => id !== folderId);
}

/**
 * Moves the item at `index` up (`-1`) or down (`+1`) by one slot.
 */
export function moveQueueItem(
  queue: readonly string[],
  index: number,
  delta: -1 | 1,
): string[] {
  const target = index + delta;
  if (
    index < 0 ||
    index >= queue.length ||
    target < 0 ||
    target >= queue.length
  ) {
    return [...queue];
  }
  const next = [...queue];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

/**
 * Reorders an item from `fromIndex` to `toIndex` (used by drag-and-drop).
 */
export function reorderQueueItem(
  queue: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    fromIndex >= queue.length ||
    toIndex < 0 ||
    toIndex >= queue.length
  ) {
    return [...queue];
  }
  const next = [...queue];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Resolves the next folder ID to read in the queue given the currently open folder.
 * - If `currentFolderId` is still in `queue`, returns the item immediately after it.
 * - If `queuePlaybackActive` is true and `currentFolderId` was already removed (auto-removed on completion),
 *   returns the new head `queue[0]`.
 */
export function resolveNextQueuedFolderId(
  queue: readonly string[],
  currentFolderId: string | null,
  queuePlaybackActive: boolean,
): string | null {
  if (queue.length === 0) return null;
  if (currentFolderId) {
    const idx = queue.indexOf(currentFolderId);
    if (idx >= 0) {
      return queue[idx + 1] ?? null;
    }
  }
  if (queuePlaybackActive) {
    return queue[0] ?? null;
  }
  return null;
}
