import type { FolderEntry, FolderMetadata, ReadingProgress } from "../types/catalog";

export type FolderSortMode =
  | "natural"
  | "added"
  | "pages"
  | "subfolders"
  | "rating"
  | "progress"
  | "updated";
export type SortDirection = "asc" | "desc";

export interface FolderSortContext {
  metadataByFolder?: Readonly<Record<string, FolderMetadata>>;
  progressByFolder?: Readonly<Record<string, ReadingProgress>>;
}

export interface FolderIndex {
  rootFolder: FolderEntry | null;
  byId: Map<string, FolderEntry>;
  childrenByParent: Map<string | null, FolderEntry[]>;
  searchableById: Map<string, string>;
  naturalRankById: Map<string, number>;
  allNonRoot: FolderEntry[];
}

export interface VirtualWindow {
  startRow: number;
  endRow: number;
  startIndex: number;
  endIndex: number;
  totalRows: number;
  totalHeight: number;
  offsetY: number;
}

const naturalCollator = new Intl.Collator("fr", {
  numeric: true,
  sensitivity: "base",
});

export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .toLowerCase()
    .trim();
}

export function compareNatural(a: string, b: string): number {
  const cmp = naturalCollator.compare(a, b);
  if (cmp !== 0) {
    return cmp;
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function buildFolderIndex(folders: FolderEntry[]): FolderIndex {
  const byId = new Map<string, FolderEntry>();
  const childrenByParent = new Map<string | null, FolderEntry[]>();
  const searchableById = new Map<string, string>();
  const allNonRoot: FolderEntry[] = [];
  let rootFolder: FolderEntry | null = null;

  for (const folder of folders) {
    byId.set(folder.id, folder);
    searchableById.set(
      folder.id,
      normalizeSearchText(`${folder.name} ${folder.relativePath}`),
    );

    if (folder.parentId === null && folder.relativePath === "") {
      rootFolder = folder;
    } else {
      allNonRoot.push(folder);
    }

    const bucket = childrenByParent.get(folder.parentId);
    if (bucket) {
      bucket.push(folder);
    } else {
      childrenByParent.set(folder.parentId, [folder]);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => compareNatural(a.name, b.name));
  }

  // Precompute natural sort rank once per index so search/filter sorting avoids repeated Intl.Collator calls
  allNonRoot.sort((a, b) => compareNatural(a.name, b.name));
  const naturalRankById = new Map<string, number>();
  if (rootFolder) {
    naturalRankById.set(rootFolder.id, -1);
  }
  for (let i = 0; i < allNonRoot.length; i += 1) {
    naturalRankById.set(allNonRoot[i].id, i);
  }

  return {
    rootFolder,
    byId,
    childrenByParent,
    searchableById,
    naturalRankById,
    allNonRoot,
  };
}

export function getBreadcrumb(
  index: FolderIndex,
  folderId: string | null,
): FolderEntry[] {
  if (!folderId) {
    return index.rootFolder ? [index.rootFolder] : [];
  }

  const trail: FolderEntry[] = [];
  const visited = new Set<string>();
  let cursor = index.byId.get(folderId) ?? null;

  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    trail.push(cursor);
    cursor = cursor.parentId ? (index.byId.get(cursor.parentId) ?? null) : null;
  }

  trail.reverse();
  return trail;
}

function progressRatio(
  folder: FolderEntry,
  progressByFolder?: Readonly<Record<string, ReadingProgress>>,
): number {
  const prog = progressByFolder?.[folder.id];
  if (!prog) return 0;
  if (prog.completed) return 1;
  const total = Math.max(1, prog.totalPages || folder.imageCount || 1);
  return Math.min(1, (prog.lastPageIndex + 1) / total);
}

export function sortFolders(
  folders: readonly FolderEntry[],
  mode: FolderSortMode,
  direction: SortDirection,
  naturalRankById?: ReadonlyMap<string, number>,
  sortContext?: FolderSortContext,
): FolderEntry[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...folders].sort((a, b) => {
    let diff = 0;
    if (mode === "added") {
      diff = (a.addedAtMs ?? 0) - (b.addedAtMs ?? 0);
    } else if (mode === "pages") {
      diff = a.totalImageCount - b.totalImageCount;
    } else if (mode === "subfolders") {
      diff = a.subfolderCount - b.subfolderCount;
    } else if (mode === "rating") {
      const ra = sortContext?.metadataByFolder?.[a.id]?.rating ?? 0;
      const rb = sortContext?.metadataByFolder?.[b.id]?.rating ?? 0;
      diff = ra - rb;
    } else if (mode === "progress") {
      diff =
        progressRatio(a, sortContext?.progressByFolder) -
        progressRatio(b, sortContext?.progressByFolder);
    } else if (mode === "updated") {
      const ua = sortContext?.metadataByFolder?.[a.id]?.updatedAtMs ?? 0;
      const ub = sortContext?.metadataByFolder?.[b.id]?.updatedAtMs ?? 0;
      diff = ua - ub;
    }
    if (diff !== 0) {
      return diff * factor;
    }
    if (naturalRankById) {
      const rankA = naturalRankById.get(a.id);
      const rankB = naturalRankById.get(b.id);
      if (rankA !== undefined && rankB !== undefined && rankA !== rankB) {
        return (rankA - rankB) * factor;
      }
    }
    return compareNatural(a.name, b.name) * factor;
  });
}

export function getVisibleFolders(
  index: FolderIndex,
  currentFolderId: string | null,
  query: string,
  sortMode: FolderSortMode,
  sortDirection: SortDirection,
  sortContext?: FolderSortContext,
): FolderEntry[] {
  const normalizedQuery = normalizeSearchText(query);

  if (normalizedQuery.length > 0) {
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const matches = index.allNonRoot.filter((folder) => {
      const hay = index.searchableById.get(folder.id) ?? "";
      return tokens.every((token) => hay.includes(token));
    });
    return sortFolders(
      matches,
      sortMode,
      sortDirection,
      index.naturalRankById,
      sortContext,
    );
  }

  const targetParentId = currentFolderId ?? index.rootFolder?.id ?? null;
  const directChildren = index.childrenByParent.get(targetParentId) ?? [];
  return sortFolders(
    directChildren,
    sortMode,
    sortDirection,
    index.naturalRankById,
    sortContext,
  );
}

export function getAdjacentFolder(
  index: FolderIndex,
  folderId: string | null,
  step: -1 | 1,
): FolderEntry | null {
  if (!folderId) return null;
  const current = index.byId.get(folderId);
  if (!current || current.parentId === null) return null;
  const siblings = index.childrenByParent.get(current.parentId) ?? [];
  const pos = siblings.findIndex((f) => f.id === folderId);
  if (pos === -1) return null;
  const target = siblings[pos + step];
  return target ?? null;
}

export function computeVirtualWindow(params: {
  itemCount: number;
  columns: number;
  rowHeight: number;
  viewportHeight: number;
  scrollTop: number;
  overscanRows?: number;
  overscanBefore?: number;
  overscanAfter?: number;
}): VirtualWindow {
  const columns = Math.max(1, params.columns);
  const overscan = params.overscanRows ?? 2;
  const overscanBefore = params.overscanBefore ?? overscan;
  const overscanAfter = params.overscanAfter ?? overscan;
  const totalRows = Math.ceil(params.itemCount / columns);
  const totalHeight = totalRows * params.rowHeight;

  if (params.itemCount === 0 || totalRows === 0) {
    return {
      startRow: 0,
      endRow: 0,
      startIndex: 0,
      endIndex: 0,
      totalRows: 0,
      totalHeight: 0,
      offsetY: 0,
    };
  }

  const safeScrollTop = Math.max(0, params.scrollTop);
  const safeViewport = Math.max(params.rowHeight, params.viewportHeight);
  const visibleRowCount = Math.ceil(safeViewport / params.rowHeight);
  const maxFirstRow = Math.max(0, totalRows - visibleRowCount);
  const firstVisibleRow = Math.min(
    maxFirstRow,
    Math.floor(safeScrollTop / params.rowHeight),
  );

  const startRow = Math.max(0, firstVisibleRow - overscanBefore);
  const endRow = Math.min(
    totalRows,
    firstVisibleRow + visibleRowCount + overscanAfter,
  );
  const startIndex = startRow * columns;
  const endIndex = Math.min(params.itemCount, endRow * columns);

  return {
    startRow,
    endRow,
    startIndex,
    endIndex,
    totalRows,
    totalHeight,
    offsetY: startRow * params.rowHeight,
  };
}
