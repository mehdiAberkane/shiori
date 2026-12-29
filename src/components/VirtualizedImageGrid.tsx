import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Bookmark,
  Columns2,
  Film,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Rows3,
  Trash2,
  Zap,
} from "lucide-react";
import { isWideDoublePage } from "../lib/justifiedLayout";
import {
  cancelPendingThumbs,
  getImageUrl,
  getThumbnailUrl,
} from "../services/backend";
import type { GridDensity, ImageEntry } from "../types/catalog";
import { JustifiedImageGrid } from "./JustifiedImageGrid";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedImageGridProps {
  images: readonly ImageEntry[];
  gridDensity?: GridDensity;
  bookmarkedPageIndices?: ReadonlySet<number>;
  selectedImageIds?: ReadonlySet<string>;
  scrollKey?: string | null;
  initialScrollTop?: number;
  scrollToIndexRequest?: { index: number; token: number } | null;
  onScrollTopChange?: (scrollTop: number) => void;
  onSelectImage?: (
    image: ImageEntry,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  onClearSelection?: () => void;
  onOpenPage: (index: number) => void;
  onQuickCopyImage?: (image: ImageEntry) => void;
  onSetFolderCover?: (image: ImageEntry) => void;
  onSetSeriesCover?: (image: ImageEntry) => void;
  onTrashImages?: (clickedImage: ImageEntry) => void;
}

const IMAGE_GRID_METRICS: Record<
  GridDensity,
  { minCardWidth: number; gap: number; rowHeight: number }
> = {
  compact: { minCardWidth: 124, gap: 10, rowHeight: 212 },
  normal: { minCardWidth: 152, gap: 12, rowHeight: 252 },
  comfortable: { minCardWidth: 186, gap: 16, rowHeight: 300 },
};

/** Deterministic subtle dark tint painted immediately before a thumbnail arrives (SHI-155). */
function placeholderTintForId(id: string): string {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 16%, 13%)`;
}

interface ImageCardProps {
  img: ImageEntry;
  index: number;
  cardHeight: number;
  bookmarked: boolean;
  isSelected: boolean;
  onSelectImage?: (
    image: ImageEntry,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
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
  isSelected,
  onSelectImage,
  onOpenPage,
  onQuickCopyImage,
  onContextMenu,
}: ImageCardProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const imgRef = useCallback((el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
  }, []);

  return (
    <div
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, img) : undefined}
      className={`group relative flex flex-col overflow-hidden rounded-lg border transition-colors ${
        isSelected
          ? "border-rose-500 bg-rose-500/15 ring-2 ring-rose-500/40"
          : "border-zinc-800/80 bg-zinc-900/60 hover:border-rose-500/60"
      }`}
    >
      <button
        type="button"
        aria-pressed={isSelected}
        data-selected={isSelected ? "true" : "false"}
        onClick={(e) => {
          e.stopPropagation();
          onSelectImage?.(img, e);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onOpenPage(index);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onOpenPage(index);
          }
        }}
        className="flex h-full w-full flex-col text-left"
      >
        <div
          style={{ backgroundColor: placeholderTintForId(img.id) }}
          className="w-full flex-1 overflow-hidden"
        >
          {failed ? (
            <div className="flex h-full w-full items-center justify-center text-zinc-600">
              <ImageIcon className="h-6 w-6" aria-hidden="true" />
            </div>
          ) : (
            <img
              ref={imgRef}
              src={
                img.extension === "avif"
                  ? getImageUrl(img.id, img)
                  : getThumbnailUrl(img.id, "grid", img)
              }
              alt={img.name}
              decoding="async"
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
              className={`h-full w-full object-cover transition-opacity duration-150 ${
                loaded ? "opacity-100" : "opacity-0"
              }`}
            />
          )}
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
      {isWideDoublePage(img) && (
        <span
          data-testid="page-wide-badge"
          title="Double page / image large"
          className="pointer-events-none absolute right-1.5 bottom-10 inline-flex items-center gap-0.5 rounded bg-indigo-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow"
        >
          <Columns2 className="h-3 w-3" aria-hidden="true" />
          2P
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
  selectedImageIds,
  scrollKey = null,
  initialScrollTop = 0,
  scrollToIndexRequest = null,
  onScrollTopChange,
  onSelectImage,
  onClearSelection,
  onOpenPage,
  onQuickCopyImage,
  onSetFolderCover,
  onSetSeriesCover,
  onTrashImages,
}: VirtualizedImageGridProps) {
  const [justifiedMode, setJustifiedMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("shiori:image-grid-layout") === "justified";
    } catch {
      return false;
    }
  });
  const [pageMenu, setPageMenu] = useState<{
    image: ImageEntry;
    x: number;
    y: number;
  } | null>(null);

  const handleSetJustifiedMode = useCallback((next: boolean) => {
    setJustifiedMode(next);
    try {
      window.localStorage.setItem(
        "shiori:image-grid-layout",
        next ? "justified" : "grid",
      );
    } catch {
      // Ignore storage errors
    }
  }, []);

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

  const hasContextMenu = Boolean(
    onSetFolderCover || onSetSeriesCover || onTrashImages,
  );

  const selectedImageIdsRef = useRef(selectedImageIds);
  selectedImageIdsRef.current = selectedImageIds;

  const handleCardContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>, img: ImageEntry) => {
      if (!hasContextMenu) return;
      event.preventDefault();
      const currentSelected = selectedImageIdsRef.current;
      if (
        onSelectImage &&
        !(
          currentSelected &&
          currentSelected.has(img.id) &&
          currentSelected.size > 1
        )
      ) {
        onSelectImage(
          img,
          event as unknown as ReactMouseEvent<HTMLButtonElement>,
        );
      }
      setPageMenu({ image: img, x: event.clientX, y: event.clientY });
    },
    [hasContextMenu, onSelectImage],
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
        isSelected={selectedImageIds?.has(img.id) ?? false}
        onSelectImage={onSelectImage}
        onOpenPage={onOpenPage}
        onQuickCopyImage={onQuickCopyImage}
        onContextMenu={hasContextMenu ? handleCardContextMenu : undefined}
      />
    ),
    [
      bookmarkedPageIndices,
      handleCardContextMenu,
      hasContextMenu,
      onOpenPage,
      onQuickCopyImage,
      onSelectImage,
      selectedImageIds,
    ],
  );

  const thumbCancelTimerRef = useRef<number | null>(null);
  const handleVisibleRangeChange = useCallback(
    (startIndex: number, endIndex: number) => {
      if (images.length === 0) return;
      if (thumbCancelTimerRef.current !== null) {
        window.clearTimeout(thumbCancelTimerRef.current);
      }
      thumbCancelTimerRef.current = window.setTimeout(() => {
        thumbCancelTimerRef.current = null;
        const visibleIds = images
          .slice(startIndex, endIndex)
          .map((img) => img.id);
        void cancelPendingThumbs(visibleIds);
      }, 120);
    },
    [images],
  );

  useEffect(() => {
    return () => {
      if (thumbCancelTimerRef.current !== null) {
        window.clearTimeout(thumbCancelTimerRef.current);
      }
    };
  }, []);

  const menuSelectedCount =
    pageMenu && selectedImageIds?.has(pageMenu.image.id)
      ? Math.max(1, selectedImageIds.size)
      : 1;

  return (
    <div
      className="flex h-full flex-col"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClearSelection?.();
        }
      }}
    >
      {images.length > 0 && (
        <div className="flex shrink-0 items-center justify-end gap-1.5 px-6 pb-2 text-xs">
          <div
            role="group"
            aria-label="Mode d'affichage des pages"
            className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5"
          >
            <button
              type="button"
              aria-pressed={!justifiedMode}
              onClick={() => handleSetJustifiedMode(false)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                !justifiedMode
                  ? "bg-rose-600 text-white"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              <LayoutGrid className="h-3 w-3" aria-hidden="true" />
              Grille
            </button>
            <button
              type="button"
              aria-pressed={justifiedMode}
              onClick={() => handleSetJustifiedMode(true)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                justifiedMode
                  ? "bg-rose-600 text-white"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              <Rows3 className="h-3 w-3" aria-hidden="true" />
              Proportions
            </button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1">
        {justifiedMode ? (
          <JustifiedImageGrid
            items={images.map((image, originalIndex) => ({
              image,
              originalIndex,
            }))}
            targetRowHeight={metrics.rowHeight}
            gap={metrics.gap}
            bookmarkedPageIndices={bookmarkedPageIndices}
            selectedImageIds={selectedImageIds}
            onSelectImage={onSelectImage}
            onOpenPage={onOpenPage}
            onQuickCopyImage={onQuickCopyImage}
            onContextMenu={hasContextMenu ? handleCardContextMenu : undefined}
          />
        ) : (
          <VirtualizedGrid
            items={images}
            minCardWidth={metrics.minCardWidth}
            rowHeight={metrics.rowHeight}
            onVisibleRangeChange={handleVisibleRangeChange}
            gap={metrics.gap}
            defaultColumns={6}
            overscanRows={2}
            testId="virtualized-image-grid"
            className="h-full overflow-y-auto px-6 pb-4"
            scrollKey={scrollKey}
            initialScrollTop={initialScrollTop}
            scrollToIndexRequest={scrollToIndexRequest}
            onScrollTopChange={onScrollTopChange}
            renderItem={renderItem}
          />
        )}
      </div>
      {pageMenu && (
        <div
          role="menu"
          aria-label={`Actions pour ${pageMenu.image.name}`}
          style={{ top: `${pageMenu.y}px`, left: `${pageMenu.x}px` }}
          className="fixed z-50 w-60 rounded-xl border border-zinc-700/90 bg-zinc-900 p-1.5 text-xs text-zinc-200 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="truncate border-b border-zinc-800 px-2.5 py-1.5 font-semibold text-zinc-400">
            {menuSelectedCount > 1
              ? `${menuSelectedCount} images sélectionnées`
              : pageMenu.image.name}
          </div>
          {onSetFolderCover && menuSelectedCount === 1 && (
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
          {onSetSeriesCover && menuSelectedCount === 1 && (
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
          {onTrashImages && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onTrashImages(pageMenu.image);
                setPageMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-300 transition-colors hover:bg-rose-500/15 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {menuSelectedCount > 1
                ? `Mettre ${menuSelectedCount} images à la corbeille`
                : "Mettre à la corbeille"}
            </button>
          )}
        </div>
      )}
    </div>
  );
});
