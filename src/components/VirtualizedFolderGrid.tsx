import { memo, useCallback } from "react";
import { CheckCircle2, Folder, Image as ImageIcon, Star } from "lucide-react";
import { getFolderViewMetrics } from "../lib/folderViewModes";
import {
  computeProgressPercent,
  getFolderReadingStatus,
} from "../lib/readingProgress";
import { getThumbnailUrl } from "../services/backend";
import type {
  FolderEntry,
  FolderViewMode,
  GridDensity,
  ReadingProgress,
} from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedFolderGridProps {
  folders: FolderEntry[];
  selectedFolderId: string | null;
  selectedFolderIds?: ReadonlySet<string>;
  showRelativePath: boolean;
  progressByFolder?: Record<string, ReadingProgress>;
  favoriteIds?: ReadonlySet<string>;
  newFolderIds?: ReadonlySet<string>;
  gridDensity?: GridDensity;
  viewMode?: FolderViewMode;
  scrollKey?: string | null;
  initialScrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
  onSelectFolder?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
  onClearSelection?: () => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onToggleFavorite?: (folder: FolderEntry) => void;
  onFolderContextMenu?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

interface FolderCardProps {
  folder: FolderEntry;
  active: boolean;
  selected: boolean;
  favorite: boolean;
  isNew: boolean;
  showRelativePath: boolean;
  progress: ReadingProgress | undefined;
  cardHeight: number;
  viewMode: FolderViewMode;
  onSelectFolder?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onToggleFavorite?: (folder: FolderEntry) => void;
  onContextMenu?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

const FolderCard = memo(function FolderCard({
  folder,
  active,
  selected,
  favorite,
  isNew,
  showRelativePath,
  progress,
  cardHeight,
  viewMode,
  onSelectFolder,
  onOpenFolder,
  onToggleFavorite,
  onContextMenu,
}: FolderCardProps) {
  const isHighlighted = selected || active;
  const handleCardClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (onSelectFolder) {
      onSelectFolder(folder, e);
    } else {
      onOpenFolder(folder);
    }
  };
  const handleCardDoubleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onOpenFolder(folder);
  };
  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onOpenFolder(folder);
    }
  };
  const isContainer = folder.subfolderCount > 0;
  const countValue = isContainer ? folder.totalImageCount : folder.imageCount;
  const status =
    folder.imageCount > 0
      ? getFolderReadingStatus(progress, folder.imageCount)
      : null;
  const progressPct =
    status === "in_progress"
      ? computeProgressPercent(progress, folder.imageCount)
      : 0;

  if (viewMode === "list") {
    return (
      <div
        style={{
          height: `${cardHeight}px`,
          contain: "layout style paint",
        }}
        className={`group flex items-center gap-2 rounded-lg border px-3 transition-colors ${
          isHighlighted
            ? "border-rose-500 bg-rose-500/15 ring-1 ring-rose-500/50"
            : "border-zinc-800/70 bg-zinc-900/40 hover:border-zinc-700"
        }`}
      >
        <button
          type="button"
          aria-selected={selected}
          onClick={handleCardClick}
          onDoubleClick={handleCardDoubleClick}
          onKeyDown={handleCardKeyDown}
          onContextMenu={
            onContextMenu
              ? (e) => {
                  e.preventDefault();
                  onContextMenu(folder, e);
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <Folder className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-100">
            {folder.name}
            {showRelativePath && folder.relativePath !== folder.name && (
              <span className="ml-2 text-xs font-normal text-zinc-500">
                {folder.relativePath}
              </span>
            )}
          </span>
          {status === "read" && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              Lu
            </span>
          )}
          {status === "in_progress" && progress && (
            <span className="shrink-0 rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              {Math.min(progress.lastPageIndex + 1, folder.imageCount)}/
              {folder.imageCount}
            </span>
          )}
          <span className="w-24 shrink-0 text-right text-xs text-zinc-400 tabular-nums">
            {folder.subfolderCount > 0
              ? `${folder.subfolderCount} ${folder.subfolderCount > 1 ? "dossiers" : "dossier"}`
              : "—"}
          </span>
          <span className="w-20 shrink-0 text-right text-xs text-zinc-400 tabular-nums">
            {countValue} {countValue > 1 ? "pages" : "page"}
          </span>
        </button>
        {onToggleFavorite && (
          <button
            type="button"
            aria-pressed={favorite}
            aria-label={
              favorite
                ? `Retirer ${folder.name} des favoris`
                : `Ajouter ${folder.name} aux favoris`
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(folder);
            }}
            className={`rounded-md p-1 transition-colors ${
              favorite
                ? "text-amber-400 hover:bg-amber-500/20"
                : "text-zinc-500 hover:text-amber-300"
            }`}
          >
            <Star
              className="h-3.5 w-3.5"
              fill={favorite ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
    );
  }

  if (viewMode === "compact-folders") {
    return (
      <div
        style={{
          height: `${cardHeight}px`,
          contain: "layout style paint",
        }}
        className={`group flex items-center gap-2 rounded-xl border px-3 transition-colors ${
          isHighlighted
            ? "border-rose-500 bg-rose-500/15 ring-1 ring-rose-500/50"
            : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
        }`}
      >
        <button
          type="button"
          aria-selected={selected}
          onClick={handleCardClick}
          onDoubleClick={handleCardDoubleClick}
          onKeyDown={handleCardKeyDown}
          onContextMenu={
            onContextMenu
              ? (e) => {
                  e.preventDefault();
                  onContextMenu(folder, e);
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <Folder className="h-5 w-5 shrink-0 text-rose-400" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-zinc-100">
              {folder.name}
            </p>
            <p className="truncate text-[11px] text-zinc-400">
              {countValue} {countValue > 1 ? "pages" : "page"}
              {isContainer ? ` · ${folder.subfolderCount} doss.` : ""}
            </p>
          </div>
        </button>
        {onToggleFavorite && (
          <button
            type="button"
            aria-pressed={favorite}
            aria-label={
              favorite
                ? `Retirer ${folder.name} des favoris`
                : `Ajouter ${folder.name} aux favoris`
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(folder);
            }}
            className={`rounded-md p-1 transition-colors ${
              favorite
                ? "text-amber-400 hover:bg-amber-500/20"
                : "text-zinc-500 hover:text-amber-300"
            }`}
          >
            <Star
              className="h-3.5 w-3.5"
              fill={favorite ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      className={`group relative flex flex-col overflow-hidden rounded-xl border transition-colors ${
        isHighlighted
          ? "border-rose-500 bg-rose-500/15 ring-1 ring-rose-500/50"
          : "border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700"
      }`}
    >
      <button
        type="button"
        aria-selected={selected}
        onClick={handleCardClick}
        onDoubleClick={handleCardDoubleClick}
        onKeyDown={handleCardKeyDown}
        onContextMenu={
          onContextMenu
            ? (e) => {
                e.preventDefault();
                onContextMenu(folder, e);
              }
            : undefined
        }
        className="flex h-full w-full flex-col text-left"
      >
        <div className="relative w-full flex-1 overflow-hidden bg-zinc-950">
        {folder.coverImageId ? (
          <img
            src={getThumbnailUrl(folder.coverImageId)}
            alt={`Couverture de ${folder.name}`}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-zinc-700">
            <ImageIcon className="h-8 w-8" aria-hidden="true" />
          </div>
        )}

        {status === "read" && (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-md bg-emerald-600/95 px-2 py-0.5 text-[10px] font-semibold text-white">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            Lu
          </span>
        )}

        {status === "in_progress" && progress && (
          <span className="absolute top-2 left-2 rounded-md bg-rose-600/95 px-2 py-0.5 text-[10px] font-semibold text-white">
            En cours · {Math.min(progress.lastPageIndex + 1, folder.imageCount)}/
            {folder.imageCount}
          </span>
        )}

        {isNew && (
          <span
            data-testid="folder-new-badge"
            className="absolute bottom-2 left-2 rounded-md bg-emerald-500/95 px-2 py-0.5 text-[10px] font-semibold text-zinc-950 shadow"
          >
            Nouveau
          </span>
        )}

        {isContainer && (
          <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-zinc-950/90 px-2 py-0.5 text-[11px] font-medium text-zinc-200">
            <Folder className="h-3 w-3 text-rose-400" aria-hidden="true" />
            {folder.subfolderCount}
          </span>
        )}

        {status === "in_progress" && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-zinc-950/80">
            <div
              className="h-full bg-rose-500"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      <div className="shrink-0 p-3">
        <p className="truncate text-sm font-medium text-zinc-100">
          {folder.name}
        </p>
        {showRelativePath && folder.relativePath !== folder.name && (
          <p className="truncate text-[11px] text-zinc-500">
            {folder.relativePath}
          </p>
        )}
        <p className="mt-1 text-xs text-zinc-400">
          {countValue} {countValue > 1 ? "pages" : "page"}
          {isContainer
            ? ` · ${folder.subfolderCount} ${folder.subfolderCount > 1 ? "dossiers" : "dossier"}`
            : ""}
        </p>
      </div>
      </button>
      {onToggleFavorite && (
        <button
          type="button"
          aria-pressed={favorite}
          aria-label={
            favorite
              ? `Retirer ${folder.name} des favoris`
              : `Ajouter ${folder.name} aux favoris`
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(folder);
          }}
          className={`absolute right-2 bottom-[68px] rounded-lg p-1.5 transition-colors ${
            favorite
              ? "bg-amber-500/20 text-amber-400 hover:bg-amber-500/30"
              : "bg-zinc-950/75 text-zinc-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-amber-300"
          }`}
        >
          <Star
            className="h-3.5 w-3.5"
            fill={favorite ? "currentColor" : "none"}
            aria-hidden="true"
          />
        </button>
      )}
    </div>
  );
});

export const VirtualizedFolderGrid = memo(function VirtualizedFolderGrid({
  folders,
  selectedFolderId,
  selectedFolderIds,
  showRelativePath,
  progressByFolder,
  favoriteIds,
  newFolderIds,
  gridDensity = "normal",
  viewMode = "grid-md",
  scrollKey = null,
  initialScrollTop = 0,
  onScrollTopChange,
  onSelectFolder,
  onClearSelection,
  onOpenFolder,
  onToggleFavorite,
  onFolderContextMenu,
}: VirtualizedFolderGridProps) {
  const metrics = getFolderViewMetrics(viewMode, gridDensity);
  const renderItem = useCallback(
    (folder: FolderEntry, _index: number, cardHeight: number) => (
      <FolderCard
        key={folder.id}
        folder={folder}
        active={folder.id === selectedFolderId}
        selected={selectedFolderIds?.has(folder.id) ?? false}
        favorite={favoriteIds?.has(folder.id) ?? false}
        isNew={newFolderIds?.has(folder.id) ?? false}
        showRelativePath={showRelativePath}
        progress={progressByFolder?.[folder.id]}
        cardHeight={cardHeight}
        viewMode={viewMode}
        onSelectFolder={onSelectFolder}
        onOpenFolder={onOpenFolder}
        onToggleFavorite={onToggleFavorite}
        onContextMenu={onFolderContextMenu}
      />
    ),
    [
      favoriteIds,
      newFolderIds,
      onFolderContextMenu,
      onOpenFolder,
      onSelectFolder,
      onToggleFavorite,
      progressByFolder,
      selectedFolderId,
      selectedFolderIds,
      showRelativePath,
      viewMode,
    ],
  );

  return (
    <div
      className="h-full w-full"
      onClick={() => {
        onClearSelection?.();
      }}
    >
      <VirtualizedGrid
        items={folders}
        minCardWidth={metrics.minCardWidth}
        rowHeight={metrics.rowHeight}
        gap={metrics.gap}
        defaultColumns={metrics.defaultColumns}
        testId="virtualized-folder-grid"
        scrollKey={scrollKey}
        initialScrollTop={initialScrollTop}
        onScrollTopChange={onScrollTopChange}
        renderItem={renderItem}
      />
    </div>
  );
});
