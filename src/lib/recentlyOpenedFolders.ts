export const RECENTLY_OPENED_STORAGE_KEY = "shiori.recentlyOpenedFolders.v1";
export const RECENTLY_OPENED_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_RECENTLY_OPENED_ENTRIES = 500;

export type RecentlyOpenedMap = Record<string, number>;

/**
 * Drops entries older than `ttlMs` (default 24 hours) and bounds the map
 * to `maxEntries` most recent folder visits.
 */
export function pruneRecentlyOpened(
  map: Readonly<RecentlyOpenedMap>,
  nowMs = Date.now(),
  ttlMs = RECENTLY_OPENED_TTL_MS,
  maxEntries = MAX_RECENTLY_OPENED_ENTRIES,
): RecentlyOpenedMap {
  const valid: Array<[string, number]> = [];
  for (const [folderId, openedAtMs] of Object.entries(map)) {
    if (
      folderId &&
      typeof openedAtMs === "number" &&
      Number.isFinite(openedAtMs) &&
      openedAtMs > 0 &&
      nowMs - openedAtMs < ttlMs &&
      openedAtMs <= nowMs + 60_000
    ) {
      valid.push([folderId, openedAtMs]);
    }
  }
  valid.sort((a, b) => b[1] - a[1]);
  const kept = valid.slice(0, maxEntries);
  const out: RecentlyOpenedMap = {};
  for (const [id, ts] of kept) {
    out[id] = ts;
  }
  return out;
}

export function markFolderRecentlyOpened(
  map: Readonly<RecentlyOpenedMap>,
  folderId: string,
  nowMs = Date.now(),
): RecentlyOpenedMap {
  if (!folderId) return pruneRecentlyOpened(map, nowMs);
  return pruneRecentlyOpened({ ...map, [folderId]: nowMs }, nowMs);
}

export function loadRecentlyOpenedFolders(
  nowMs = Date.now(),
): RecentlyOpenedMap {
  try {
    const raw = window.localStorage.getItem(RECENTLY_OPENED_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const pruned = pruneRecentlyOpened(parsed as RecentlyOpenedMap, nowMs);
    if (Object.keys(pruned).length !== Object.keys(parsed).length) {
      saveRecentlyOpenedFolders(pruned, nowMs);
    }
    return pruned;
  } catch {
    return {};
  }
}

export function saveRecentlyOpenedFolders(
  map: Readonly<RecentlyOpenedMap>,
  nowMs = Date.now(),
): RecentlyOpenedMap {
  const pruned = pruneRecentlyOpened(map, nowMs);
  try {
    window.localStorage.setItem(
      RECENTLY_OPENED_STORAGE_KEY,
      JSON.stringify(pruned),
    );
  } catch {
    // Ignore storage quota or private mode errors
  }
  return pruned;
}

export function getRecentlyOpenedFolderIds(
  map: Readonly<RecentlyOpenedMap>,
  nowMs = Date.now(),
): Set<string> {
  return new Set(Object.keys(pruneRecentlyOpened(map, nowMs)));
}
