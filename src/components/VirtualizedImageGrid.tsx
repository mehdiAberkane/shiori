import {
  memo,
  useCallback,
  useEffect,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Bookmark, Film, Image as ImageIcon, Layers, Zap } from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { GridDensity, ImageEntry } from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedImageGridProps {
  images: readonly ImageEntry[];
  gridDensity?: GridDensity;
  bookmarkedPageIndices?: ReadonlySet<number>;
  onOpenPage: (index: number) => void;
  onQuickCopyImage?: (image: ImageEntry) => void;
  onSetFolderCover?: (image: ImageEntry) => void;
  onSetSeriesCover?: (image: ImageEntry) => void;
}

const IMAGE_GRID_METRICS: Record<
  GridDensity,
  { minCardWidth: number; gap: number; rowHeight: number }
> = {
  compact: { minCardWidth: 124, gap: 10, rowHeight: 212 },
  normal: { minCardWidth: 152, gap: 12, rowHeight: 252 },
  comfortable: { minCardWidth: 186, gap: 16, rowHeight: 300 },
};

interface ImageCardProps {
  img: ImageEntry;
  index: number;
  cardHeight: number;
  bookmarked: boolean;
  onOpenPage: (index: number) => void;
  onQuickCopyImage?: (image: ImageEntry) => void;
  onContextMenu?: (
    event: ReactMouseEvent<HTMLDivElement>,
    img: ImageEntry,
  ) => void;
}

const ImageCard = memo(function ImageCard({
  img,
  index,
  cardHeight,
  bookmarked,
  onOpenPage,
  onQuickCopyImage,
  onContextMenu,
}: ImageCardProps) {
  return (
    <div
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, img) : undefined}
      className="group relative flex flex-col overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-900/60 transition-colors hover:border-rose-500/60"
    >
      <button
        type="button"
        onClick={() => onOpenPage(index)}
        className="flex h-full w-full flex-col text-left"
      >
        <div className="w-full flex-1 overflow-hidden bg-zinc-950">
          <img
            src={getThumbnailUrl(img.id, "grid", img)}
            alt={img.name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
          />
        </div>
        <div className="flex w-full shrink-0 items-center justify-between gap-2 px-2.5 py-2 text-xs">
          <span className="truncate font-medium text-zinc-200">{img.name}</span>
          {img.isAnimatedGif && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
              <Film className="h-3 w-3" aria-hidden="true" />
              GIF
            </span>
          )}
        </div>
      </button>
      {bookmarked && (
        <span
          data-testid="page-bookmark-badge"
          title="Page marquée"
          className="pointer-events-none absolute top-1.5 left-1.5 inline-flex items-center rounded-md bg-zinc-950/85 p-1 text-amber-400 shadow"
        >
          <Bookmark className="h-3.5 w-3.5 fill-amber-400" aria-hidden="true" />
        </span>
      )}
      {onQuickCopyImage && (
        <button
          type="button"
          aria-label={`Copie rapide de ${img.name}`}
          title="Copie rapide vers le dossier configuré"
          onClick={(e) => {
            e.stopPropagation();
            onQuickCopyImage(img);
          }}
          className="absolute top-1.5 right-1.5 rounded-md bg-zinc-950/80 p-1 text-rose-300 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-rose-600 hover:text-white"
        >
          <Zap className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
});

export const VirtualizedImageGrid = memo(function VirtualizedImageGrid({
  images,
  gridDensity = "normal",
  bookmarkedPageIndices,
  onOpenPage,
  onQuickCopyImage,
  onSetFolderCover,
  onSetSeriesCover,
}: VirtualizedImageGridProps) {
  const [pageMenu, setPageMenu] = useState<{
    image: ImageEntry;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!pageMenu) return;
    const close = () => setPageMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPageMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [pageMenu]);

  const handleCardContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>, img: ImageEntry) => {
      if (!onSetFolderCover && !onSetSeriesCover) return;
      event.preventDefault();
      setPageMenu({ image: img, x: event.clientX, y: event.clientY });
    },
    [onSetFolderCover, onSetSeriesCover],
  );

  const metrics = IMAGE_GRID_METRICS[gridDensity];
  const renderItem = useCallback(
    (img: ImageEntry, idx: number, cardHeight: number) => (
      <ImageCard
        key={img.id}
        img={img}
        index={idx}
        cardHeight={cardHeight}
        bookmarked={bookmarkedPageIndices?.has(idx) ?? false}
        onOpenPage={onOpenPage}
        onQuickCopyImage={onQuickCopyImage}
        onContextMenu={
          onSetFolderCover || onSetSeriesCover ? handleCardContextMenu : undefined
        }
      />
    ),
    [
      bookmarkedPageIndices,
      handleCardContextMenu,
      onOpenPage,
      onQuickCopyImage,
      onSetFolderCover,
      onSetSeriesCover,
    ],
  );

  return (
    <>
      <VirtualizedGrid
        items={images}
        minCardWidth={metrics.minCardWidth}
        rowHeight={metrics.rowHeight}
        gap={metrics.gap}
        defaultColumns={6}
        overscanRows={2}
        testId="virtualized-image-grid"
        className="h-full overflow-y-auto px-6 pb-4"
        renderItem={renderItem}
      />
      {pageMenu && (
        <div
          role="menu"
          aria-label={`Actions pour ${pageMenu.image.name}`}
          style={{ top: `${pageMenu.y}px`, left: `${pageMenu.x}px` }}
          className="fixed z-50 w-60 rounded-xl border border-zinc-700/90 bg-zinc-900 p-1.5 text-xs text-zinc-200 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="truncate border-b border-zinc-800 px-2.5 py-1.5 font-semibold text-zinc-400">
            {pageMenu.image.name}
          </div>
          {onSetFolderCover && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onSetFolderCover(pageMenu.image);
                setPageMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
            >
              <ImageIcon className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              Utiliser comme couverture
            </button>
          )}
          {onSetSeriesCover && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onSetSeriesCover(pageMenu.image);
                setPageMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
            >
              <Layers className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
              Utiliser comme couverture de la série
            </button>
          )}
        </div>
      )}
    </>
  );
});
