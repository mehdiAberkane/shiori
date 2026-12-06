import { useEffect, useMemo, useRef, useState } from "react";
import {
  computeWebtoonLayout,
  computeWebtoonVisibleRange,
} from "../lib/readingModes";
import { getImageUrl, getViewImageUrl } from "../services/backend";
import type { ImageEntry } from "../types/catalog";

interface WebtoonStripProps {
  folderName: string;
  images: ImageEntry[];
  jumpTarget: { index: number; token: number } | null;
  fullWidth: boolean;
  onActivePageChange: (index: number) => void;
  onDoubleClick: () => void;
}

const DEFAULT_VIEWPORT_HEIGHT = 800;
const DEFAULT_COLUMN_WIDTH = 860;
const MAX_CONTAINED_COLUMN_WIDTH = 920;

export function WebtoonStrip({
  folderName,
  images,
  jumpTarget,
  fullWidth,
  onActivePageChange,
  onDoubleClick,
}: WebtoonStripProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastReportedRef = useRef<number>(-1);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({
    width: DEFAULT_COLUMN_WIDTH,
    height: DEFAULT_VIEWPORT_HEIGHT,
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const measure = () => {
      setViewport({
        width: el.clientWidth > 0 ? el.clientWidth : DEFAULT_COLUMN_WIDTH,
        height: el.clientHeight > 0 ? el.clientHeight : DEFAULT_VIEWPORT_HEIGHT,
      });
    };

    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columnWidth = fullWidth
    ? viewport.width
    : Math.min(viewport.width, MAX_CONTAINED_COLUMN_WIDTH);

  const layout = useMemo(
    () => computeWebtoonLayout(images, columnWidth),
    [images, columnWidth],
  );

  // Jump smoothly/instantly when user drags the scrubber or uses Home/End
  useEffect(() => {
    if (!jumpTarget || !scrollRef.current) return;
    const clamped = Math.max(0, Math.min(jumpTarget.index, images.length - 1));
    const offset = layout.offsets[clamped] ?? 0;
    scrollRef.current.scrollTop = offset;
    setScrollTop(offset);
  }, [images.length, jumpTarget, layout.offsets]);

  const range = useMemo(
    () => computeWebtoonVisibleRange(layout, scrollTop, viewport.height, 1200),
    [layout, scrollTop, viewport.height],
  );

  useEffect(() => {
    if (range.activeIndex !== lastReportedRef.current) {
      lastReportedRef.current = range.activeIndex;
      onActivePageChange(range.activeIndex);
    }
  }, [onActivePageChange, range.activeIndex]);

  const visibleSlice = useMemo(() => {
    const items: Array<{ index: number; image: ImageEntry; top: number; height: number }> = [];
    for (let i = range.startIndex; i < range.endIndex; i++) {
      items.push({
        index: i,
        image: images[i],
        top: layout.offsets[i],
        height: layout.heights[i],
      });
    }
    return items;
  }, [images, layout.heights, layout.offsets, range.endIndex, range.startIndex]);

  return (
    <div
      ref={scrollRef}
      data-testid="webtoon-strip"
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onDoubleClick={onDoubleClick}
      className="h-full w-full overflow-y-auto overflow-x-hidden bg-black"
    >
      <div
        className="relative mx-auto"
        style={{
          width: `${columnWidth}px`,
          height: `${layout.totalHeight}px`,
        }}
      >
        {visibleSlice.map(({ index, image, top, height }) => (
          <div
            key={image.id}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: `${height}px`,
              transform: `translateY(${top}px)`,
            }}
            className="flex items-center justify-center bg-zinc-950/60"
          >
            <img
              src={
                image.isAnimatedGif
                  ? getImageUrl(image.id, image)
                  : getViewImageUrl(
                      image.id,
                      Math.round(
                        (typeof window !== "undefined" && window.innerWidth > 0
                          ? window.innerWidth
                          : 1920) *
                          (typeof window !== "undefined" &&
                          window.devicePixelRatio > 0
                            ? window.devicePixelRatio
                            : 1),
                      ),
                      image,
                    )
              }
              alt={`${folderName} — page ${index + 1} (${image.name})`}
              decoding="async"
              draggable={false}
              className="block h-full w-full object-contain select-none"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
