import { Folder, Image as ImageIcon } from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { FolderEntry } from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedFolderGridProps {
  folders: FolderEntry[];
  selectedFolderId: string | null;
  showRelativePath: boolean;
  onOpenFolder: (folder: FolderEntry) => void;
}

const CARD_MIN_WIDTH = 178;
const GRID_GAP = 16;
const ROW_HEIGHT = 296;

export function VirtualizedFolderGrid({
  folders,
  selectedFolderId,
  showRelativePath,
  onOpenFolder,
}: VirtualizedFolderGridProps) {
  return (
    <VirtualizedGrid
      items={folders}
      minCardWidth={CARD_MIN_WIDTH}
      rowHeight={ROW_HEIGHT}
      gap={GRID_GAP}
      defaultColumns={4}
      testId="virtualized-folder-grid"
      renderItem={(folder, _index, cardHeight) => {
        const active = folder.id === selectedFolderId;
        const isContainer = folder.subfolderCount > 0;
        const countValue = isContainer
          ? folder.totalImageCount
          : folder.imageCount;

        return (
          <button
            key={folder.id}
            type="button"
            onClick={() => onOpenFolder(folder)}
            style={{ height: `${cardHeight}px` }}
            className={`group flex flex-col overflow-hidden rounded-xl border text-left transition ${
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
                  className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-zinc-700">
                  <ImageIcon className="h-8 w-8" aria-hidden="true" />
                </div>
              )}

              {isContainer && (
                <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-zinc-950/85 px-2 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-xs">
                  <Folder
                    className="h-3 w-3 text-rose-400"
                    aria-hidden="true"
                  />
                  {folder.subfolderCount}
                </span>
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
              <p className="mt-0.5 text-xs text-zinc-400">
                {countValue} {countValue > 1 ? "pages" : "page"}
              </p>
            </div>
          </button>
        );
      }}
    />
  );
}
