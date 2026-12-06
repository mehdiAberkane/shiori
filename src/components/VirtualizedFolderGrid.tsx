import { useEffect, useMemo, useRef, useState } from "react";
import { Folder, Image as ImageIcon } from "lucide-react";
import { computeVirtualWindow } from "../lib/explorer";
import { getThumbnailUrl } from "../services/backend";
import type { FolderEntry } from "../types/catalog";

interface VirtualizedFolderGridProps {
  folders: FolderEntry[];
  selectedFolderId: string | null;
  showRelativePath: boolean;
  onOpenFolder: (folder: FolderEntry) => void;
}

const CARD_MIN_WIDTH = 178;
const GRID_GAP = 16;
const ROW_HEIGHT = 296;
const DEFAULT_VIEWPORT_HEIGHT = 720;
const DEFAULT_COLUMNS = 4;

function computeColumnCount(containerWidth: number): number {
  if (containerWidth <= 0) {
    return DEFAULT_COLUMNS;
  }
  return Math.max(2, Math.floor((containerWidth + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP)));
}

export function VirtualizedFolderGrid({
  folders,
  selectedFolderId,
  showRelativePath,
  onOpenFolder,
}: VirtualizedFolderGridProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({
    width: 0,
    height: DEFAULT_VIEWPORT_HEIGHT,
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateSize = () => {
      setViewport({
        width: el.clientWidth,
        height: el.clientHeight > 0 ? el.clientHeight : DEFAULT_VIEWPORT_HEIGHT,
      });
    };

    updateSize();

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columns = computeColumnCount(viewport.width);

  const windowSlice = useMemo(
    () =>
      computeVirtualWindow({
        itemCount: folders.length,
        columns,
        rowHeight: ROW_HEIGHT,
        viewportHeight: viewport.height,
        scrollTop,
        overscanRows: 2,
      }),
    [folders.length, columns, viewport.height, scrollTop],
  );

  const visibleFolders = useMemo(
    () => folders.slice(windowSlice.startIndex, windowSlice.endIndex),
    [folders, windowSlice.startIndex, windowSlice.endIndex],
  );

  return (
    <div
      ref={scrollRef}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      data-testid="virtualized-folder-grid"
      className="h-full overflow-y-auto px-6 py-4"
    >
      <div
        className="relative w-full"
        style={{ height: `${windowSlice.totalHeight}px` }}
      >
        <div
          className="absolute inset-x-0 grid gap-4"
          style={{
            transform: `translateY(${windowSlice.offsetY}px)`,
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          }}
        >
          {visibleFolders.map((folder) => {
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
                style={{ height: `${ROW_HEIGHT - GRID_GAP}px` }}
                className={`group flex flex-col overflow-hidden rounded-xl border text-left transition ${
                  active
                    ? "border-rose-500 bg-zinc-900 ring-1 ring-rose-500/40"
                    : "border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700"
                }`}
              >
                <div className="relative flex-1 w-full overflow-hidden bg-zinc-950">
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
                      <Folder className="h-3 w-3 text-rose-400" aria-hidden="true" />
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
          })}
        </div>
      </div>
    </div>
  );
}
