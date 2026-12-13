import type { FolderIndex } from "./explorer";

export interface FolderSelectionState {
  selectedIds: Set<string>;
  anchorId: string | null;
}

export interface SelectionClickModifiers {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export function createEmptyFolderSelection(): FolderSelectionState {
  return { selectedIds: new Set<string>(), anchorId: null };
}

/**
 * Windows Explorer-style folder selection reducer:
 * - Plain click: selects only `clickedId` and sets it as the range anchor.
 * - Ctrl/Cmd + click: toggles `clickedId` in the current selection and updates anchor.
 * - Shift + click: selects the contiguous range between `anchorId` and `clickedId`
 *   in `orderedIds` (preserving `anchorId` for subsequent Shift+clicks).
 */
export function applyFolderSelectionClick(
  state: FolderSelectionState,
  orderedIds: readonly string[],
  clickedId: string,
  modifiers: SelectionClickModifiers = {},
): FolderSelectionState {
  const { shiftKey = false, ctrlKey = false, metaKey = false } = modifiers;
  const additive = ctrlKey || metaKey;

  if (shiftKey && state.anchorId !== null) {
    const anchorIdx = orderedIds.indexOf(state.anchorId);
    const targetIdx = orderedIds.indexOf(clickedId);
    if (anchorIdx !== -1 && targetIdx !== -1) {
      const start = Math.min(anchorIdx, targetIdx);
      const end = Math.max(anchorIdx, targetIdx);
      const next = additive ? new Set(state.selectedIds) : new Set<string>();
      for (let i = start; i <= end; i++) {
        next.add(orderedIds[i]);
      }
      return { selectedIds: next, anchorId: state.anchorId };
    }
  }

  if (additive) {
    const next = new Set(state.selectedIds);
    if (next.has(clickedId)) {
      next.delete(clickedId);
    } else {
      next.add(clickedId);
    }
    return { selectedIds: next, anchorId: clickedId };
  }

  return {
    selectedIds: new Set<string>([clickedId]),
    anchorId: clickedId,
  };
}

export function selectAllFolders(
  orderedIds: readonly string[],
): FolderSelectionState {
  return {
    selectedIds: new Set<string>(orderedIds),
    anchorId: orderedIds[0] ?? null,
  };
}

export function pruneFolderSelection(
  state: FolderSelectionState,
  validIds: ReadonlySet<string>,
): FolderSelectionState {
  if (state.selectedIds.size === 0 && state.anchorId === null) {
    return state;
  }
  let changed = false;
  const next = new Set<string>();
  for (const id of state.selectedIds) {
    if (validIds.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  const nextAnchor =
    state.anchorId && validIds.has(state.anchorId) ? state.anchorId : null;
  if (!changed && nextAnchor === state.anchorId) {
    return state;
  }
  return { selectedIds: next, anchorId: nextAnchor };
}

/**
 * Returns the ordered list of currently visible (expanded) folder IDs in the sidebar tree
 * so `Shift+click` range selection follows the exact visual top-to-bottom order (SHI-78).
 */
export function collectVisibleTreeFolderIds(
  index: FolderIndex,
  expandedIds: ReadonlySet<string>,
): string[] {
  if (!index.rootFolder) {
    return [];
  }
  const out: string[] = [];
  const visit = (folderId: string) => {
    out.push(folderId);
    if (!expandedIds.has(folderId)) {
      return;
    }
    const children = index.childrenByParent.get(folderId) ?? [];
    for (const child of children) {
      visit(child.id);
    }
  };
  visit(index.rootFolder.id);
  return out;
}
