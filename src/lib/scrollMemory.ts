export const MAX_SCROLL_MEMORY_ENTRIES = 200;

/**
 * Stores a bounded LRU map of `scrollTop` positions keyed by folder/view ID.
 * Mutates the map in place so scroll listeners can record positions in refs
 * with zero React re-renders.
 */
export function recordScrollPosition(
  store: Map<string, number>,
  key: string,
  scrollTop: number,
  maxEntries = MAX_SCROLL_MEMORY_ENTRIES,
): void {
  if (!key || !Number.isFinite(scrollTop)) {
    return;
  }
  const normalized = Math.max(0, Math.round(scrollTop));
  // Refresh LRU recency by deleting before re-inserting
  store.delete(key);
  store.set(key, normalized);
  while (store.size > maxEntries) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

export function readScrollPosition(
  store: ReadonlyMap<string, number>,
  key: string,
): number {
  return store.get(key) ?? 0;
}
