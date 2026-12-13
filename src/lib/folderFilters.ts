import { getFolderReadingStatus } from "./readingProgress";
import type {
  FolderEntry,
  FolderMetadata,
  ReadingProgress,
  ReadingStatus,
} from "../types/catalog";

export type FilterStatus = ReadingStatus | "all";

export interface FolderFilterCriteria {
  status: FilterStatus;
  tags: string[];
  minRating: number | null;
  favoritesOnly: boolean;
  addedWithinDays: number | null;
}

export interface SavedFolderFilter {
  id: string;
  name: string;
  criteria: FolderFilterCriteria;
}

export const EMPTY_FOLDER_FILTER: FolderFilterCriteria = {
  status: "all",
  tags: [],
  minRating: null,
  favoritesOnly: false,
  addedWithinDays: null,
};

export const SAVED_FILTERS_STORAGE_KEY = "shiori.savedFilters.v1";

export function hasActiveFolderFilter(criteria: FolderFilterCriteria): boolean {
  return (
    criteria.status !== "all" ||
    criteria.tags.length > 0 ||
    (criteria.minRating !== null && criteria.minRating > 0) ||
    criteria.favoritesOnly ||
    (criteria.addedWithinDays !== null && criteria.addedWithinDays > 0)
  );
}

/**
 * Single-pass O(N) combined filter over up to tens of thousands of folders (SHI-66).
 */
export function applyCombinedFolderFilter(
  folders: readonly FolderEntry[],
  criteria: FolderFilterCriteria,
  progressByFolder: Readonly<Record<string, ReadingProgress>>,
  metadataByFolder: Readonly<Record<string, FolderMetadata>>,
  nowMs: number = Date.now(),
): FolderEntry[] {
  if (!hasActiveFolderFilter(criteria)) {
    return [...folders];
  }

  const requiredStatus = criteria.status;
  const requiredTags = criteria.tags.map((t) => t.toLowerCase());
  const minRating = criteria.minRating ?? 0;
  const favoritesOnly = criteria.favoritesOnly;
  const minAddedAtMs =
    criteria.addedWithinDays && criteria.addedWithinDays > 0
      ? nowMs - criteria.addedWithinDays * 86_400_000
      : 0;

  const out: FolderEntry[] = [];
  for (let i = 0; i < folders.length; i++) {
    const folder = folders[i];

    if (minAddedAtMs > 0) {
      const added = folder.addedAtMs ?? 0;
      if (added < minAddedAtMs) {
        continue;
      }
    }

    const meta = metadataByFolder[folder.id];
    if (favoritesOnly && !meta?.favorite) {
      continue;
    }

    if (minRating > 0) {
      const rating = meta?.rating ?? 0;
      if (rating < minRating) {
        continue;
      }
    }

    if (requiredTags.length > 0) {
      const folderTags = meta?.tags;
      if (!folderTags || folderTags.length < requiredTags.length) {
        continue;
      }
      let allMatch = true;
      for (let t = 0; t < requiredTags.length; t++) {
        const needle = requiredTags[t];
        let found = false;
        for (let k = 0; k < folderTags.length; k++) {
          if (folderTags[k].toLowerCase() === needle) {
            found = true;
            break;
          }
        }
        if (!found) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) {
        continue;
      }
    }

    if (requiredStatus !== "all") {
      const effectiveCount =
        folder.imageCount > 0 ? folder.imageCount : folder.totalImageCount;
      const status = getFolderReadingStatus(
        progressByFolder[folder.id],
        effectiveCount,
      );
      if (status !== requiredStatus) {
        continue;
      }
    }

    out.push(folder);
  }

  return out;
}

function sanitizeCriteria(raw: unknown): FolderFilterCriteria {
  if (!raw || typeof raw !== "object") {
    return { ...EMPTY_FOLDER_FILTER, tags: [] };
  }
  const obj = raw as Record<string, unknown>;
  const status: FilterStatus =
    obj.status === "unread" ||
    obj.status === "in_progress" ||
    obj.status === "read"
      ? obj.status
      : "all";
  const tags = Array.isArray(obj.tags)
    ? obj.tags
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim())
    : [];
  const minRating =
    typeof obj.minRating === "number" && obj.minRating >= 1 && obj.minRating <= 5
      ? Math.round(obj.minRating)
      : null;
  const favoritesOnly = obj.favoritesOnly === true;
  const addedWithinDays =
    typeof obj.addedWithinDays === "number" &&
    Number.isFinite(obj.addedWithinDays) &&
    obj.addedWithinDays > 0
      ? Math.round(obj.addedWithinDays)
      : null;
  return { status, tags, minRating, favoritesOnly, addedWithinDays };
}

export function loadSavedFilters(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): SavedFolderFilter[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_FILTERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedFolderFilter[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== "string" || typeof rec.name !== "string") continue;
      const name = rec.name.trim();
      if (!name) continue;
      out.push({
        id: rec.id,
        name: name.slice(0, 64),
        criteria: sanitizeCriteria(rec.criteria),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveSavedFilters(
  filters: readonly SavedFolderFilter[],
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(SAVED_FILTERS_STORAGE_KEY, JSON.stringify(filters));
  } catch {
    // Ignore storage quota errors
  }
}

export function upsertSavedFilter(
  existing: readonly SavedFolderFilter[],
  name: string,
  criteria: FolderFilterCriteria,
): SavedFolderFilter[] {
  const trimmed = name.trim().slice(0, 64);
  if (!trimmed) return [...existing];
  const normalized = trimmed.toLowerCase();
  const idx = existing.findIndex((f) => f.name.toLowerCase() === normalized);
  const entry: SavedFolderFilter = {
    id: idx >= 0 ? existing[idx].id : `flt_${Date.now().toString(36)}`,
    name: trimmed,
    criteria: sanitizeCriteria(criteria),
  };
  if (idx >= 0) {
    const next = [...existing];
    next[idx] = entry;
    return next;
  }
  return [...existing, entry];
}
