import { memo, useCallback } from "react";
import { Film } from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { GridDensity, ImageEntry } from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedImageGridProps {
  images: readonly ImageEntry[];
  gridDensity?: GridDensity;
  onOpenPage: (index: number) => void;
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
  onOpenPage: (index: number) => void;
}

const ImageCard = memo(function ImageCard({
  img,
  index,
  cardHeight,
  onOpenPage,
}: ImageCardProps) {
  return (
    <button
      type="button"
      onClick={() => onOpenPage(index)}
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      className="group flex flex-col overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-900/60 text-left transition-colors hover:border-rose-500/60"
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
  );
});

export const VirtualizedImageGrid = memo(function VirtualizedImageGrid({
  images,
  gridDensity = "normal",
  onOpenPage,
}: VirtualizedImageGridProps) {
  const metrics = IMAGE_GRID_METRICS[gridDensity];
  const renderItem = useCallback(
    (img: ImageEntry, idx: number, cardHeight: number) => (
      <ImageCard
        key={img.id}
        img={img}
        index={idx}
        cardHeight={cardHeight}
        onOpenPage={onOpenPage}
      />
    ),
    [onOpenPage],
  );

  return (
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
  );
});
