import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Bookmark, Columns2, Film, Image as ImageIcon, Zap } from "lucide-react";
import {
  computeJustifiedRows,
  isWideDoublePage,
} from "../lib/justifiedLayout";
import { getImageUrl, getThumbnailUrl } from "../services/backend";
import type { ImageEntry } from "../types/catalog";

interface JustifiedImageGridProps {
  items: ReadonlyArray<{ image: ImageEntry; originalIndex: number }>;
  targetRowHeight: number;
  gap: number;
  bookmarkedPageIndices?: ReadonlySet<number>;
  selectedImageIds?: ReadonlySet<string>;
  onSelectImage?: (
    image: ImageEntry,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  onOpenPage: (originalIndex: number) => void;
  onQuickCopyImage?: (image: ImageEntry) => void;
  onContextMenu?: (
    event: ReactMouseEvent<HTMLDivElement>,
    image: ImageEntry,
  ) => void;
}

const DEFAULT_CONTAINER_WIDTH = 960;
const DEFAULT_VIEWPORT_HEIGHT = 720;
const OVERSCAN_PX = 600;
const CAPTION_HEIGHT = 28;

export const JustifiedImageGrid = memo(function JustifiedImageGrid({
  items,
  targetRowHeight,
  gap,
  bookmarkedPageIndices,
  selectedImageIds,
  onSelectImage,
  onOpenPage,
  onQuickCopyImage,
  onContextMenu,
}: JustifiedImageGridProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({
    width: DEFAULT_CONTAINER_WIDTH,
    height: DEFAULT_VIEWPORT_HEIGHT,
  });
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const innerWidth = Math.max(240, el.clientWidth - 48); // px-6 padding
      setSize({
        width: el.clientWidth > 0 ? innerWidth : DEFAULT_CONTAINER_WIDTH,
        height: el.clientHeight > 0 ? el.clientHeight : DEFAULT_VIEWPORT_HEIGHT,
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(
    () =>
      computeJustifiedRows(
        items.map((x) => x.image),
        size.width,
        targetRowHeight,
        gap,
      ),
    [gap, items, size.width, targetRowHeight],
  );

  const visibleRows = useMemo(() => {
    const minY = Math.max(0, scrollTop - OVERSCAN_PX);
    const maxY = scrollTop + size.height + OVERSCAN_PX;
    return layout.rows.filter(
      (row) => row.top + row.height + CAPTION_HEIGHT >= minY && row.top <= maxY,
    );
  }, [layout.rows, scrollTop, size.height]);

  return (
    <div
      ref={containerRef}
      data-testid="justified-image-grid"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="h-full overflow-y-auto px-6 pb-4"
    >
      <div
        className="relative w-full"
        style={{ height: `${layout.totalHeight + CAPTION_HEIGHT}px` }}
      >
        {visibleRows.map((row) => (
          <div
            key={row.top}
            data-testid="justified-image-row"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              transform: `translateY(${row.top}px)`,
              gap: `${gap}px`,
            }}
            className="flex items-start"
          >
            {row.items.map((cell) => {
              const entry = items[cell.index];
              if (!entry) return null;
              const { image: img, originalIndex } = entry;
              const isSelected = selectedImageIds?.has(img.id) ?? false;
              const bookmarked = bookmarkedPageIndices?.has(originalIndex) ?? false;
              const wide = isWideDoublePage(img);

              return (
                <div
                  key={img.id}
                  style={{
                    width: `${cell.width}px`,
                    height: `${cell.height}px`,
                    contain: "layout style paint",
                  }}
                  onContextMenu={
                    onContextMenu ? (e) => onContextMenu(e, img) : undefined
                  }
                  className={`group relative shrink-0 overflow-hidden rounded-lg border transition-colors ${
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
                      onOpenPage(originalIndex);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        onOpenPage(originalIndex);
                      }
                    }}
                    className="relative flex h-full w-full items-center justify-center bg-zinc-950"
                  >
                    <img
                      src={
                        img.extension === "avif"
                          ? getImageUrl(img.id, img)
                          : getThumbnailUrl(img.id, "grid", img)
                      }
                      alt={img.name}
                      decoding="async"
                      className="h-full w-full object-contain"
                    />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/85 via-black/50 to-transparent px-2 py-1 text-left text-[11px] font-medium text-zinc-100">
                      {img.name}
                    </span>
                  </button>

                  {bookmarked && (
                    <span
                      data-testid="page-bookmark-badge"
                      title="Page marquée"
                      className="pointer-events-none absolute top-1.5 left-1.5 inline-flex items-center rounded-md bg-zinc-950/85 p-1 text-amber-400 shadow"
                    >
                      <Bookmark
                        className="h-3.5 w-3.5 fill-amber-400"
                        aria-hidden="true"
                      />
                    </span>
                  )}

                  {wide && (
                    <span
                      data-testid="page-wide-badge"
                      title="Double page / image large"
                      className="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center gap-0.5 rounded bg-indigo-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow"
                    >
                      <Columns2 className="h-3 w-3" aria-hidden="true" />
                      2P
                    </span>
                  )}

                  {img.isAnimatedGif && (
                    <span className="pointer-events-none absolute top-1.5 right-8 inline-flex items-center gap-0.5 rounded bg-rose-500/85 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      <Film className="h-3 w-3" aria-hidden="true" />
                      GIF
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
            })}
          </div>
        ))}
        {items.length === 0 && (
          <div className="flex h-full items-center justify-center text-zinc-600">
            <ImageIcon className="h-6 w-6" aria-hidden="true" />
          </div>
        )}
      </div>
    </div>
  );
});
