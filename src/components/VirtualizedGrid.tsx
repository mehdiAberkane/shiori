import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { computeVirtualWindow } from "../lib/explorer";

export interface VirtualizedGridProps<T> {
  items: readonly T[];
  minCardWidth: number;
  rowHeight: number;
  gap: number;
  defaultColumns?: number;
  defaultViewportHeight?: number;
  overscanRows?: number;
  testId?: string;
  className?: string;
  scrollKey?: string | null;
  initialScrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
  renderItem: (item: T, index: number, cardHeight: number) => ReactNode;
}

const DEFAULT_VIEWPORT_HEIGHT = 720;
const DEFAULT_COLUMNS = 4;

export function computeGridColumnCount(
  containerWidth: number,
  minCardWidth: number,
  gap: number,
  defaultColumns = DEFAULT_COLUMNS,
): number {
  if (containerWidth <= 0) {
    return defaultColumns;
  }
  return Math.max(
    2,
    Math.floor((containerWidth + gap) / (minCardWidth + gap)),
  );
}

/**
 * Dependency-free virtualized responsive grid that only mounts cards intersecting
 * the scroll viewport (plus `overscanRows`). Listens passively to scroll events and
 * only triggers a React state update when the first visible row changes.
 */
export function VirtualizedGrid<T>({
  items,
  minCardWidth,
  rowHeight,
  gap,
  defaultColumns = DEFAULT_COLUMNS,
  defaultViewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  overscanRows = 2,
  testId,
  className = "h-full overflow-y-auto px-6 py-4",
  scrollKey = null,
  initialScrollTop = 0,
  onScrollTopChange,
  renderItem,
}: VirtualizedGridProps<T>) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isRestoringScrollRef = useRef(false);
  const onScrollTopChangeRef = useRef(onScrollTopChange);
  onScrollTopChangeRef.current = onScrollTopChange;
  const [firstVisibleRow, setFirstVisibleRow] = useState(() =>
    Math.floor(Math.max(0, initialScrollTop) / rowHeight),
  );
  const [viewport, setViewport] = useState({
    width: 0,
    height: defaultViewportHeight,
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateSize = () => {
      const nextWidth = el.clientWidth;
      const nextHeight =
        el.clientHeight > 0 ? el.clientHeight : defaultViewportHeight;
      setViewport((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };

    updateSize();

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [defaultViewportHeight]);

  // Restore exact scrollTop synchronously when mounting or switching scrollKey (SHI-75)
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const targetTop = Math.max(0, initialScrollTop);
    isRestoringScrollRef.current = true;
    el.scrollTop = targetTop;
    isRestoringScrollRef.current = false;
    const nextRow = Math.floor(targetTop / rowHeight);
    setFirstVisibleRow((prev) => (prev === nextRow ? prev : nextRow));
  }, [scrollKey, initialScrollTop, rowHeight]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const onScroll = () => {
      const currentTop = Math.max(0, el.scrollTop);
      if (!isRestoringScrollRef.current) {
        onScrollTopChangeRef.current?.(currentTop);
      }
      const nextRow = Math.floor(currentTop / rowHeight);
      setFirstVisibleRow((prev) => (prev === nextRow ? prev : nextRow));
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [rowHeight]);

  const columns = computeGridColumnCount(
    viewport.width,
    minCardWidth,
    gap,
    defaultColumns,
  );

  const windowSlice = useMemo(
    () =>
      computeVirtualWindow({
        itemCount: items.length,
        columns,
        rowHeight,
        viewportHeight: viewport.height,
        scrollTop: firstVisibleRow * rowHeight,
        overscanRows,
      }),
    [
      items.length,
      columns,
      rowHeight,
      viewport.height,
      firstVisibleRow,
      overscanRows,
    ],
  );

  const visibleItems = useMemo(
    () => items.slice(windowSlice.startIndex, windowSlice.endIndex),
    [items, windowSlice.startIndex, windowSlice.endIndex],
  );

  const cardHeight = Math.max(40, rowHeight - gap);

  return (
    <div ref={scrollRef} data-testid={testId} className={className}>
      <div
        className="relative w-full"
        style={{ height: `${windowSlice.totalHeight}px` }}
      >
        <div
          className="absolute inset-x-0 grid"
          style={{
            gap: `${gap}px`,
            transform: `translateY(${windowSlice.offsetY}px)`,
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          }}
        >
          {visibleItems.map((item, offset) =>
            renderItem(item, windowSlice.startIndex + offset, cardHeight),
          )}
        </div>
      </div>
    </div>
  );
}
