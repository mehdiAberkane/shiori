import { Film } from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { ImageEntry } from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedImageGridProps {
  images: readonly ImageEntry[];
  onOpenPage: (index: number) => void;
}

const IMAGE_CARD_MIN_WIDTH = 152;
const IMAGE_GRID_GAP = 12;
const IMAGE_ROW_HEIGHT = 252;

export function VirtualizedImageGrid({
  images,
  onOpenPage,
}: VirtualizedImageGridProps) {
  return (
    <VirtualizedGrid
      items={images}
      minCardWidth={IMAGE_CARD_MIN_WIDTH}
      rowHeight={IMAGE_ROW_HEIGHT}
      gap={IMAGE_GRID_GAP}
      defaultColumns={6}
      overscanRows={2}
      testId="virtualized-image-grid"
      className="h-full overflow-y-auto px-6 pb-4"
      renderItem={(img, idx, cardHeight) => (
        <button
          key={img.id}
          type="button"
          onClick={() => onOpenPage(idx)}
          style={{ height: `${cardHeight}px` }}
          className="group flex flex-col overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-900/60 text-left transition hover:border-rose-500/60"
        >
          <div className="w-full flex-1 overflow-hidden bg-zinc-950">
            <img
              src={getThumbnailUrl(img.id, "grid", img)}
              alt={img.name}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
            />
          </div>
          <div className="flex w-full shrink-0 items-center justify-between gap-2 px-2.5 py-2 text-xs">
            <span className="truncate font-medium text-zinc-200">
              {img.name}
            </span>
            {img.isAnimatedGif && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                <Film className="h-3 w-3" aria-hidden="true" />
                GIF
              </span>
            )}
          </div>
        </button>
      )}
    />
  );
}
