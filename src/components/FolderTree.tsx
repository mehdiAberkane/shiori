import { memo, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
} from "lucide-react";
import type { FolderIndex } from "../lib/explorer";
import { formatMissingChaptersList } from "../lib/series";
import type { FolderEntry } from "../types/catalog";

interface FolderTreeProps {
  index: FolderIndex;
  currentFolderId: string | null;
  selectedFolderIds?: ReadonlySet<string>;
  recentlyOpenedIds?: ReadonlySet<string>;
  missingChaptersByFolder?: ReadonlyMap<string, number[]>;
  expandedIds: Set<string>;
  onToggleExpand: (folderId: string) => void;
  onSelectFolder: (
    folder: FolderEntry,
    event?: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  onFolderContextMenu?: (
    folder: FolderEntry,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
}

const MAX_CHILDREN_PER_BATCH = 80;

interface TreeBranchProps {
  folder: FolderEntry;
  depth: number;
  index: FolderIndex;
  currentFolderId: string | null;
  selectedFolderIds?: ReadonlySet<string>;
  recentlyOpenedIds?: ReadonlySet<string>;
  missingChaptersByFolder?: ReadonlyMap<string, number[]>;
  expandedIds: Set<string>;
  onToggleExpand: (folderId: string) => void;
  onSelectFolder: (
    folder: FolderEntry,
    event?: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  onFolderContextMenu?: (
    folder: FolderEntry,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
}

const TreeBranch = memo(function TreeBranch({
  folder,
  depth,
  index,
  currentFolderId,
  selectedFolderIds,
  recentlyOpenedIds,
  missingChaptersByFolder,
  expandedIds,
  onToggleExpand,
  onSelectFolder,
  onFolderContextMenu,
}: TreeBranchProps) {
  const [visibleLimit, setVisibleLimit] = useState(MAX_CHILDREN_PER_BATCH);
  const children = index.childrenByParent.get(folder.id) ?? [];
  const hasChildren = children.length > 0;
  const isExpanded = expandedIds.has(folder.id);
  const isCurrent = folder.id === currentFolderId;
  const isSelected = selectedFolderIds?.has(folder.id) ?? false;
  const isRecentlyOpened =
    folder.parentId !== null && (recentlyOpenedIds?.has(folder.id) ?? false);
  const missingChapters = missingChaptersByFolder?.get(folder.id);
  const shownChildren = isExpanded ? children.slice(0, visibleLimit) : [];
  const remaining = children.length - shownChildren.length;

  return (
    <li>
      <div
        className={`flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs transition ${
          isSelected
            ? "bg-rose-500/20 font-medium text-rose-100 ring-1 ring-rose-500/50"
            : isCurrent
              ? "bg-rose-500/15 font-medium text-rose-200"
              : "text-zinc-300 hover:bg-zinc-800/70 hover:text-white"
        }`}
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={
              isExpanded ? `Replier ${folder.name}` : `Déplier ${folder.name}`
            }
            onClick={() => onToggleExpand(folder.id)}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span className="inline-block h-4 w-4 shrink-0" aria-hidden="true" />
        )}

        <button
          type="button"
          aria-selected={isSelected}
          onClick={(e) => onSelectFolder(folder, e)}
          onContextMenu={
            onFolderContextMenu
              ? (e) => {
                  e.preventDefault();
                  onFolderContextMenu(folder, e);
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {isCurrent ? (
            <FolderOpen
              className="h-3.5 w-3.5 shrink-0 text-rose-400"
              aria-hidden="true"
            />
          ) : (
            <Folder
              className="h-3.5 w-3.5 shrink-0 text-zinc-500"
              aria-hidden="true"
            />
          )}
          <span className="truncate">{folder.name}</span>{" "}
          {isRecentlyOpened && (
            <span
              data-testid="tree-recently-opened-dot"
              title="Ouvert au cours des dernières 24 heures"
              aria-label="Ouvert récemment"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
            />
          )}
          {missingChapters && missingChapters.length > 0 && (
            <span
              data-testid="tree-missing-chapters-badge"
              title={`Chapitres manquants : ${formatMissingChaptersList(missingChapters)}`}
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/20 px-1 py-0.5 text-[10px] font-semibold text-amber-300"
            >
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
              {missingChapters.length}
            </span>
          )}
          <span className="ml-auto shrink-0 text-[10px] text-zinc-500">
            {folder.totalImageCount}
          </span>
        </button>
      </div>

      {isExpanded && hasChildren && (
        <ul className="space-y-0.5">
          {shownChildren.map((child) => (
            <TreeBranch
              key={child.id}
              folder={child}
              depth={depth + 1}
              index={index}
              currentFolderId={currentFolderId}
              selectedFolderIds={selectedFolderIds}
              recentlyOpenedIds={recentlyOpenedIds}
              missingChaptersByFolder={missingChaptersByFolder}
              expandedIds={expandedIds}
              onToggleExpand={onToggleExpand}
              onSelectFolder={onSelectFolder}
              onFolderContextMenu={onFolderContextMenu}
            />
          ))}
          {remaining > 0 && (
            <li style={{ paddingLeft: `${(depth + 1) * 12 + 22}px` }}>
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + MAX_CHILDREN_PER_BATCH)}
                className="py-1 text-[11px] text-rose-400 hover:text-rose-300"
              >
                Afficher {Math.min(remaining, MAX_CHILDREN_PER_BATCH)} de plus ({remaining} restants)
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
});

export const FolderTree = memo(function FolderTree({
  index,
  currentFolderId,
  selectedFolderIds,
  recentlyOpenedIds,
  missingChaptersByFolder,
  expandedIds,
  onToggleExpand,
  onSelectFolder,
  onFolderContextMenu,
}: FolderTreeProps) {
  if (!index.rootFolder) {
    return null;
  }

  return (
    <nav aria-label="Arborescence des dossiers" className="px-2 pb-4">
      <p className="mb-1.5 px-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">
        Arborescence
      </p>
      <ul className="space-y-0.5">
        <TreeBranch
          folder={index.rootFolder}
          depth={0}
          index={index}
          currentFolderId={currentFolderId}
          selectedFolderIds={selectedFolderIds}
          recentlyOpenedIds={recentlyOpenedIds}
          missingChaptersByFolder={missingChaptersByFolder}
          expandedIds={expandedIds}
          onToggleExpand={onToggleExpand}
          onSelectFolder={onSelectFolder}
          onFolderContextMenu={onFolderContextMenu}
        />
      </ul>
    </nav>
  );
});
