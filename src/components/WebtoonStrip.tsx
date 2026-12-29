import { useEffect, useMemo, useRef, useState } from "react";
import {
  computeWebtoonLayout,
  computeWebtoonVisibleRange,
} from "../lib/readingModes";
import { scalingFilterToCssImageRendering } from "../lib/viewerScale";
import { getImageUrl, getViewImageUrl } from "../services/backend";
import type { ImageEntry, ImageScalingFilter } from "../types/catalog";

interface WebtoonStripProps {
  folderName: string;
  images: ImageEntry[];
  jumpTarget: { index: number; token: number } | null;
  fullWidth: boolean;
  scalingFilter?: ImageScalingFilter;
  onActivePageChange: (index: number) => void;
  onDoubleClick: () => void;
  autoScrollActive?: boolean;
  autoScrollSpeedPxPerSec?: number;
  onAutoScrollPause?: () => void;
  onAutoScrollSpeedDelta?: (deltaPxPerSec: number) => void;
  onAutoScrollReachEnd?: () => void;
}

export const MIN_AUTOSCROLL_SPEED = 20;
export const MAX_AUTOSCROLL_SPEED = 600;
export const DEFAULT_AUTOSCROLL_SPEED = 120;
export const AUTOSCROLL_SPEED_STEP = 20;

export function clampAutoScrollSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return DEFAULT_AUTOSCROLL_SPEED;
  return Math.round(
    Math.max(MIN_AUTOSCROLL_SPEED, Math.min(MAX_AUTOSCROLL_SPEED, speed)),
  );
}

const DEFAULT_VIEWPORT_HEIGHT = 800;
const DEFAULT_COLUMN_WIDTH = 860;
const MAX_CONTAINED_COLUMN_WIDTH = 920;

export function WebtoonStrip({
  folderName,
  images,
  jumpTarget,
  fullWidth,
  scalingFilter = "smooth",
  onActivePageChange,
  onDoubleClick,
  autoScrollActive = false,
  autoScrollSpeedPxPerSec = DEFAULT_AUTOSCROLL_SPEED,
  onAutoScrollPause,
  onAutoScrollSpeedDelta,
  onAutoScrollReachEnd,
}: WebtoonStripProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastReportedRef = useRef<number>(-1);
  const appliedJumpTokenRef = useRef<number | null>(null);
  const prevColumnWidthRef = useRef<number | null>(null);
  const speedRef = useRef<number>(autoScrollSpeedPxPerSec);
  speedRef.current = autoScrollSpeedPxPerSec;
  const onPauseRef = useRef(onAutoScrollPause);
  onPauseRef.current = onAutoScrollPause;
  const onReachEndRef = useRef(onAutoScrollReachEnd);
  onReachEndRef.current = onAutoScrollReachEnd;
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

  const isJumpPending =
    jumpTarget !== null && appliedJumpTokenRef.current !== jumpTarget.token;

  // Jump smoothly/instantly when mounting in webtoon mode, switching mode, or scrubbing
  useEffect(() => {
    if (!jumpTarget || !scrollRef.current) return;
    if (appliedJumpTokenRef.current === jumpTarget.token) return;
    const clamped = Math.max(0, Math.min(jumpTarget.index, images.length - 1));
    const offset = layout.offsets[clamped] ?? 0;
    appliedJumpTokenRef.current = jumpTarget.token;
    scrollRef.current.scrollTop = offset;
    setScrollTop(offset);
  }, [images.length, jumpTarget, layout.offsets]);

  const range = useMemo(
    () => computeWebtoonVisibleRange(layout, scrollTop, viewport.height, 1200),
    [layout, scrollTop, viewport.height],
  );

  useEffect(() => {
    if (isJumpPending) {
      return;
    }
    if (range.activeIndex !== lastReportedRef.current) {
      lastReportedRef.current = range.activeIndex;
      onActivePageChange(range.activeIndex);
    }
  }, [isJumpPending, onActivePageChange, range.activeIndex]);

  // Recenter on the current active page when layout columnWidth changes (resize / fullscreen)
  // without replaying any stale jumpTarget (SHI-92).
  useEffect(() => {
    const prevWidth = prevColumnWidthRef.current;
    prevColumnWidthRef.current = columnWidth;
    if (
      prevWidth === null ||
      prevWidth === columnWidth ||
      !scrollRef.current ||
      isJumpPending
    ) {
      return;
    }
    const activeIdx = lastReportedRef.current;
    if (activeIdx >= 0 && activeIdx < layout.offsets.length) {
      const offset = layout.offsets[activeIdx] ?? 0;
      scrollRef.current.scrollTop = offset;
      setScrollTop(offset);
    }
  }, [columnWidth, isJumpPending, layout.offsets]);

  // Smooth rAF continuous auto-scroll with sub-pixel accumulator (SHI-71)
  useEffect(() => {
    if (!autoScrollActive) return;
    const el = scrollRef.current;
    if (!el) return;

    let rafId = 0;
    let lastTs: number | null = null;
    let remainder = 0;

    const tick = (ts: number) => {
      if (lastTs === null) {
        lastTs = ts;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const dtSec = Math.min(Math.max(0, (ts - lastTs) / 1000), 0.1);
      lastTs = ts;

      const rawDelta = speedRef.current * dtSec + remainder;
      const step = Math.floor(rawDelta);
      remainder = rawDelta - step;

      const maxScrollTop = Math.max(0, layout.totalHeight - viewport.height);
      if (step > 0) {
        const nextTop = Math.min(maxScrollTop, el.scrollTop + step);
        el.scrollTop = nextTop;
        setScrollTop(nextTop);
      }

      if (maxScrollTop > 0 && el.scrollTop >= maxScrollTop - 1) {
        if (onReachEndRef.current) {
          onReachEndRef.current();
        } else {
          onPauseRef.current?.();
        }
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [autoScrollActive, layout.totalHeight, viewport.height]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !autoScrollActive || !onAutoScrollSpeedDelta) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      onAutoScrollSpeedDelta(
        event.deltaY > 0 ? AUTOSCROLL_SPEED_STEP : -AUTOSCROLL_SPEED_STEP,
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [autoScrollActive, onAutoScrollSpeedDelta]);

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
      onClick={() => {
        if (autoScrollActive) {
          onAutoScrollPause?.();
        }
      }}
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
                        columnWidth *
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
              style={{
                imageRendering: scalingFilterToCssImageRendering(scalingFilter),
              }}
              className="block h-full w-full object-contain select-none"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
