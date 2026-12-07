import { memo, useCallback } from "react";
import { CheckCircle2, Folder, Image as ImageIcon, Star } from "lucide-react";
import {
  computeProgressPercent,
  getFolderReadingStatus,
} from "../lib/readingProgress";
import { getThumbnailUrl } from "../services/backend";
import type { FolderEntry, GridDensity, ReadingProgress } from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedFolderGridProps {
  folders: FolderEntry[];
  selectedFolderId: string | null;
  showRelativePath: boolean;
  progressByFolder?: Record<string, ReadingProgress>;
  favoriteIds?: ReadonlySet<string>;
  gridDensity?: GridDensity;
  onOpenFolder: (folder: FolderEntry) => void;
  onToggleFavorite?: (folder: FolderEntry) => void;
  onFolderContextMenu?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

const FOLDER_GRID_METRICS: Record<
  GridDensity,
  { minCardWidth: number; gap: number; rowHeight: number }
> = {
  compact: { minCardWidth: 146, gap: 12, rowHeight: 248 },
  normal: { minCardWidth: 178, gap: 16, rowHeight: 296 },
  comfortable: { minCardWidth: 214, gap: 20, rowHeight: 344 },
};

interface FolderCardProps {
  folder: FolderEntry;
  active: boolean;
  favorite: boolean;
  showRelativePath: boolean;
  progress: ReadingProgress | undefined;
  cardHeight: number;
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
  favorite,
  showRelativePath,
  progress,
  cardHeight,
  onOpenFolder,
  onToggleFavorite,
  onContextMenu,
}: FolderCardProps) {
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

  return (
    <div
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      className={`group relative flex flex-col overflow-hidden rounded-xl border transition-colors ${
        active
          ? "border-rose-500 bg-zinc-900 ring-1 ring-rose-500/40"
          : "border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700"
      }`}
    >
      <button
        type="button"
        onClick={() => onOpenFolder(folder)}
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
  showRelativePath,
  progressByFolder,
  favoriteIds,
  gridDensity = "normal",
  onOpenFolder,
  onToggleFavorite,
  onFolderContextMenu,
}: VirtualizedFolderGridProps) {
  const metrics = FOLDER_GRID_METRICS[gridDensity];
  const renderItem = useCallback(
    (folder: FolderEntry, _index: number, cardHeight: number) => (
      <FolderCard
        key={folder.id}
        folder={folder}
        active={folder.id === selectedFolderId}
        favorite={favoriteIds?.has(folder.id) ?? false}
        showRelativePath={showRelativePath}
        progress={progressByFolder?.[folder.id]}
        cardHeight={cardHeight}
        onOpenFolder={onOpenFolder}
        onToggleFavorite={onToggleFavorite}
        onContextMenu={onFolderContextMenu}
      />
    ),
    [
      favoriteIds,
      onFolderContextMenu,
      onOpenFolder,
      onToggleFavorite,
      progressByFolder,
      selectedFolderId,
      showRelativePath,
    ],
  );

  return (
    <VirtualizedGrid
      items={folders}
      minCardWidth={metrics.minCardWidth}
      rowHeight={metrics.rowHeight}
      gap={metrics.gap}
      defaultColumns={4}
      testId="virtualized-folder-grid"
      renderItem={renderItem}
    />
  );
});
