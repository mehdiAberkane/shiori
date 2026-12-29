import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowDownUp,
  Bookmark,
  Columns2,
  CornerDownRight,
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
  type ImageGridSortBy,
  type ImageGridSortDir,
  type IndexedImage,
  computeScrollbarMarkers,
  filterAndSortImages,
} from "../lib/imageGridTools";
import {
  DEFAULT_THUMB_SCALE,
  scaleCardMetrics,
  selectThumbnailTierForCard,
  stepThumbnailScaleFromWheel,
} from "../lib/thumbnailScale";
import {
  type ThumbnailSize,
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
  thumbnailScale?: number;
  onThumbnailScaleChange?: (scale: number) => void;
  bookmarkedPageIndices?: ReadonlySet<number>;
  resumePageIndex?: number | null;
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
  thumbTier: ThumbnailSize;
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
  thumbTier,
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
                  : getThumbnailUrl(img.id, thumbTier, img)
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
  thumbnailScale = DEFAULT_THUMB_SCALE,
  onThumbnailScaleChange,
  bookmarkedPageIndices,
  resumePageIndex = null,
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
  const [sortBy, setSortBy] = useState<ImageGridSortBy>("name");
  const [sortDir, setSortDir] = useState<ImageGridSortDir>("asc");
  const [gifOnly, setGifOnly] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [jumpPageInput, setJumpPageInput] = useState("");
  const [localScrollRequest, setLocalScrollRequest] = useState<{
    index: number;
    token: number;
  } | null>(null);
  const localScrollTokenRef = useRef(1);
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
    setSortBy("name");
    setSortDir("asc");
    setGifOnly(false);
    setBookmarkedOnly(false);
    setJumpPageInput("");
    setLocalScrollRequest(null);
  }, [scrollKey]);

  const displayedItems = useMemo(
    () =>
      filterAndSortImages(images, {
        sortBy,
        sortDir,
        gifOnly,
        bookmarkedOnly,
        bookmarkedPageIndices,
      }),
    [bookmarkedOnly, bookmarkedPageIndices, gifOnly, images, sortBy, sortDir],
  );

  const gifCount = useMemo(
    () => images.reduce((acc, img) => acc + (img.isAnimatedGif ? 1 : 0), 0),
    [images],
  );
  const bookmarkCount = bookmarkedPageIndices?.size ?? 0;

  const scrollbarMarkers = useMemo(
    () =>
      computeScrollbarMarkers(
        displayedItems,
        bookmarkedPageIndices,
        resumePageIndex,
      ),
    [bookmarkedPageIndices, displayedItems, resumePageIndex],
  );

  const triggerScrollToDisplayedIndex = useCallback((displayedIndex: number) => {
    setLocalScrollRequest({
      index: displayedIndex,
      token: localScrollTokenRef.current++,
    });
  }, []);

  const handleJumpToPageSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (images.length === 0) return;
      const parsed = Number.parseInt(jumpPageInput.trim(), 10);
      if (!Number.isFinite(parsed)) return;
      const targetOriginalIndex = Math.max(
        0,
        Math.min(images.length - 1, parsed - 1),
      );
      const foundDisplayedIndex = displayedItems.findIndex(
        (item) => item.originalIndex === targetOriginalIndex,
      );
      if (foundDisplayedIndex !== -1) {
        triggerScrollToDisplayedIndex(foundDisplayedIndex);
      } else {
        // Target page is currently filtered out -> reset filters and scroll directly
        setGifOnly(false);
        setBookmarkedOnly(false);
        setSortBy("name");
        setSortDir("asc");
        triggerScrollToDisplayedIndex(targetOriginalIndex);
      }
      setJumpPageInput(String(targetOriginalIndex + 1));
    },
    [displayedItems, images.length, jumpPageInput, triggerScrollToDisplayedIndex],
  );

  const effectiveScrollRequest = localScrollRequest ?? scrollToIndexRequest;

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

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const scaleRef = useRef(thumbnailScale);
  scaleRef.current = thumbnailScale;

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || !onThumbnailScaleChange) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      onThumbnailScaleChange(
        stepThumbnailScaleFromWheel(scaleRef.current, event.deltaY),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onThumbnailScaleChange]);

  const metrics = scaleCardMetrics(IMAGE_GRID_METRICS[gridDensity], thumbnailScale);
  const dpr =
    typeof window !== "undefined" && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  const thumbTier = selectThumbnailTierForCard(metrics.minCardWidth, dpr);

  const renderItem = useCallback(
    (item: IndexedImage, _displayIdx: number, cardHeight: number) => (
      <ImageCard
        key={item.image.id}
        img={item.image}
        index={item.originalIndex}
        cardHeight={cardHeight}
        thumbTier={thumbTier}
        bookmarked={bookmarkedPageIndices?.has(item.originalIndex) ?? false}
        isSelected={selectedImageIds?.has(item.image.id) ?? false}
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
      thumbTier,
    ],
  );

  const thumbCancelTimerRef = useRef<number | null>(null);
  const handleVisibleRangeChange = useCallback(
    (startIndex: number, endIndex: number) => {
      if (displayedItems.length === 0) return;
      if (thumbCancelTimerRef.current !== null) {
        window.clearTimeout(thumbCancelTimerRef.current);
      }
      thumbCancelTimerRef.current = window.setTimeout(() => {
        thumbCancelTimerRef.current = null;
        const visibleIds = displayedItems
          .slice(startIndex, endIndex)
          .map((item) => item.image.id);
        void cancelPendingThumbs(visibleIds);
      }, 120);
    },
    [displayedItems],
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
      ref={wrapperRef}
      data-thumb-scale={thumbnailScale}
      className="flex h-full flex-col"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClearSelection?.();
        }
      }}
    >
      {images.length > 0 && (
        <div
          data-testid="image-grid-toolbar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-6 pb-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <label className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="hidden sm:inline">Tri :</span>
              <select
                aria-label="Trier les pages"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as ImageGridSortBy)}
                className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 focus:border-rose-500 focus:outline-none"
              >
                <option value="name">Nom</option>
                <option value="date">Date</option>
                <option value="size">Taille</option>
                <option value="dimensions">Dimensions</option>
              </select>
            </label>
            <button
              type="button"
              aria-label="Inverser l'ordre de tri"
              title={sortDir === "asc" ? "Ordre croissant" : "Ordre décroissant"}
              onClick={() =>
                setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))
              }
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-600 hover:text-white"
            >
              <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{sortDir === "asc" ? "↑" : "↓"}</span>
            </button>

            <button
              type="button"
              aria-pressed={gifOnly}
              onClick={() => setGifOnly((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 transition ${
                gifOnly
                  ? "border-rose-500/70 bg-rose-500/20 text-rose-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:text-white"
              }`}
            >
              <Film className="h-3.5 w-3.5" aria-hidden="true" />
              <span>GIF seulement</span>
              {gifCount > 0 && (
                <span className="text-[10px] opacity-80">({gifCount})</span>
              )}
            </button>

            <button
              type="button"
              aria-pressed={bookmarkedOnly}
              onClick={() => setBookmarkedOnly((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 transition ${
                bookmarkedOnly
                  ? "border-amber-500/70 bg-amber-500/20 text-amber-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:text-white"
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pages avec marque-page</span>
              {bookmarkCount > 0 && (
                <span className="text-[10px] opacity-80">({bookmarkCount})</span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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

            <form
              onSubmit={handleJumpToPageSubmit}
              className="flex items-center gap-1.5"
            >
              <input
                type="number"
                min={1}
                max={images.length}
                value={jumpPageInput}
                onChange={(e) => setJumpPageInput(e.target.value)}
                placeholder={`Aller à la page (1–${images.length})`}
                aria-label="Aller à la page"
                className="w-36 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="Atteindre la page"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200 transition hover:border-rose-500/70 hover:text-white"
              >
                <CornerDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Aller</span>
              </button>
            </form>
          </div>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {displayedItems.length === 0 && images.length > 0 ? (
          <div
            data-testid="image-grid-empty-filter"
            className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-400"
          >
            <p>Aucune page ne correspond aux filtres actifs.</p>
            <button
              type="button"
              onClick={() => {
                setGifOnly(false);
                setBookmarkedOnly(false);
              }}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-200 hover:border-zinc-500 hover:text-white"
            >
              Réinitialiser les filtres
            </button>
          </div>
        ) : justifiedMode ? (
          <JustifiedImageGrid
            items={displayedItems}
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
            items={displayedItems}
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
            scrollToIndexRequest={effectiveScrollRequest}
            onScrollTopChange={onScrollTopChange}
            renderItem={renderItem}
          />
        )}
        {scrollbarMarkers.length > 0 && (
          <div
            data-testid="image-grid-scrollbar-markers"
            aria-label="Repères de défilement"
            className="pointer-events-none absolute top-2 right-0.5 bottom-4 z-10 w-2.5"
          >
            {scrollbarMarkers.map((marker) => (
              <button
                key={`${marker.kind}-${marker.originalIndex}`}
                type="button"
                data-testid={
                  marker.kind === "resume"
                    ? "scrollbar-resume-marker"
                    : "scrollbar-bookmark-marker"
                }
                title={
                  marker.kind === "resume"
                    ? `Position de reprise : page ${marker.originalIndex + 1}`
                    : `Marque-page : page ${marker.originalIndex + 1}`
                }
                aria-label={
                  marker.kind === "resume"
                    ? `Aller à la position de reprise (page ${marker.originalIndex + 1})`
                    : `Aller au marque-page (page ${marker.originalIndex + 1})`
                }
                style={{ top: `${marker.percent}%` }}
                onClick={(e) => {
                  e.stopPropagation();
                  triggerScrollToDisplayedIndex(marker.displayedIndex);
                }}
                className={`pointer-events-auto absolute right-0 h-1.5 w-2.5 -translate-y-1/2 rounded-full transition-transform hover:scale-125 ${
                  marker.kind === "resume"
                    ? "bg-rose-500 ring-1 ring-rose-300/70"
                    : "bg-amber-400"
                }`}
              />
            ))}
          </div>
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
