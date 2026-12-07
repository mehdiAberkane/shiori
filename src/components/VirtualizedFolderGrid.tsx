import { memo, useCallback } from "react";
import { CheckCircle2, Folder, Image as ImageIcon } from "lucide-react";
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
  gridDensity?: GridDensity;
  onOpenFolder: (folder: FolderEntry) => void;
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
  showRelativePath: boolean;
  progress: ReadingProgress | undefined;
  cardHeight: number;
  onOpenFolder: (folder: FolderEntry) => void;
  onContextMenu?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

const FolderCard = memo(function FolderCard({
  folder,
  active,
  showRelativePath,
  progress,
  cardHeight,
  onOpenFolder,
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
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-colors ${
        active
          ? "border-rose-500 bg-zinc-900 ring-1 ring-rose-500/40"
          : "border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700"
      }`}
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
  );
});

export const VirtualizedFolderGrid = memo(function VirtualizedFolderGrid({
  folders,
  selectedFolderId,
  showRelativePath,
  progressByFolder,
  gridDensity = "normal",
  onOpenFolder,
  onFolderContextMenu,
}: VirtualizedFolderGridProps) {
  const metrics = FOLDER_GRID_METRICS[gridDensity];
  const renderItem = useCallback(
    (folder: FolderEntry, _index: number, cardHeight: number) => (
      <FolderCard
        key={folder.id}
        folder={folder}
        active={folder.id === selectedFolderId}
        showRelativePath={showRelativePath}
        progress={progressByFolder?.[folder.id]}
        cardHeight={cardHeight}
        onOpenFolder={onOpenFolder}
        onContextMenu={onFolderContextMenu}
      />
    ),
    [
      onFolderContextMenu,
      onOpenFolder,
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
