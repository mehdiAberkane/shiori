export const MAX_FOLDER_HISTORY_ENTRIES = 200;

export interface FolderHistoryState {
  entries: string[];
  index: number;
}

export interface FolderHistoryTransition {
  state: FolderHistoryState;
  folderId: string;
}

/**
 * Creates a fresh folder navigation history rooted at `initialFolderId`.
 */
export function createFolderHistory(
  initialFolderId: string | null,
): FolderHistoryState {
  if (!initialFolderId) {
    return { entries: [], index: -1 };
  }
  return { entries: [initialFolderId], index: 0 };
}

/**
 * Records a new folder visit, truncating any forward branch and ignoring
 * consecutive visits to the currently active folder.
 */
export function pushFolderHistory(
  state: FolderHistoryState,
  folderId: string,
  maxEntries = MAX_FOLDER_HISTORY_ENTRIES,
): FolderHistoryState {
  if (state.index >= 0 && state.entries[state.index] === folderId) {
    return state;
  }

  const head = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const nextEntries = [...head, folderId];
  const limit = Math.max(1, maxEntries);

  if (nextEntries.length > limit) {
    const trimmed = nextEntries.slice(nextEntries.length - limit);
    return { entries: trimmed, index: trimmed.length - 1 };
  }

  return { entries: nextEntries, index: nextEntries.length - 1 };
}

function findPreviousValidIndex(
  state: FolderHistoryState,
  validIds?: ReadonlySet<string>,
): number {
  for (let i = state.index - 1; i >= 0; i -= 1) {
    if (!validIds || validIds.has(state.entries[i])) {
      return i;
    }
  }
  return -1;
}

function findNextValidIndex(
  state: FolderHistoryState,
  validIds?: ReadonlySet<string>,
): number {
  for (let i = state.index + 1; i < state.entries.length; i += 1) {
    if (!validIds || validIds.has(state.entries[i])) {
      return i;
    }
  }
  return -1;
}

export function canGoBackFolderHistory(
  state: FolderHistoryState,
  validIds?: ReadonlySet<string>,
): boolean {
  return findPreviousValidIndex(state, validIds) >= 0;
}

export function canGoForwardFolderHistory(
  state: FolderHistoryState,
  validIds?: ReadonlySet<string>,
): boolean {
  return findNextValidIndex(state, validIds) >= 0;
}

/**
 * Steps one valid entry backward in folder navigation history.
 */
export function goBackFolderHistory(
  state: FolderHistoryState,
  validIds?: ReadonlySet<string>,
): FolderHistoryTransition | null {
  const targetIndex = findPreviousValidIndex(state, validIds);
  if (targetIndex < 0) {
    return null;
  }
  return {
    state: { entries: state.entries, index: targetIndex },
    folderId: state.entries[targetIndex],
  };
}

/**
 * Steps one valid entry forward in folder navigation history.
 */
export function goForwardFolderHistory(
  state: FolderHistoryState,
  validIds?: ReadonlySet<string>,
): FolderHistoryTransition | null {
  const targetIndex = findNextValidIndex(state, validIds);
  if (targetIndex < 0) {
    return null;
  }
  return {
    state: { entries: state.entries, index: targetIndex },
    folderId: state.entries[targetIndex],
  };
}
