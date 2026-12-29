import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns2,
  Film,
  GalleryVertical,
  Info,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Search,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  DEFAULT_PREFETCH_MEMORY_BUDGET_BYTES,
  ImagePrefetchCache,
  type PrefetchCandidate,
  computePrefetchOrder,
  estimateDecodedImageBytes,
} from "../lib/prefetch";
import {
  type ReadingDirection,
  type ReadingMode,
  buildDoublePageSpreads,
  findSpreadIndexForPage,
  orderSpreadForDisplay,
} from "../lib/readingModes";
import {
  DEFAULT_SHORTCUTS,
  type ShortcutMap,
} from "../lib/customShortcuts";
import { type FitMode, resolveViewerKeyAction } from "../lib/viewerKeys";
import {
  DEFAULT_ZOOM_STATE,
  GIF_SPEED_OPTIONS,
  type GifPlaybackSpeed,
  LOUPE_ZOOM,
  SLIDESHOW_INTERVALS_MS,
  type SlideshowIntervalMs,
  type ZoomPanState,
  computeNextSlideshowPage,
  panByDelta,
  stepGifFrame,
  zoomAtPoint,
} from "../lib/viewerZoom";
import {
  DEFAULT_READING_COMFORT,
  type MarginCropRect,
  type ReadingComfortSettings,
  buildComfortCssFilter,
  buildCropStyle,
  loadReadingComfort,
  saveReadingComfort,
} from "../lib/readingComfort";
import {
  cancelPendingViews,
  detectImageMargins,
  getImageUrl,
  getThumbnailUrl,
  getViewImageUrl,
} from "../services/backend";
import {
  type ScrubberPreviewPosition,
  computeScrubberPageIndex,
  computeScrubberPreviewPercent,
} from "../lib/viewerScrubber";
import {
  DEFAULT_CLICK_ZONE_WIDTH_PERCENT,
  resolveClickZoneAction,
} from "../lib/viewerClickZones";
import {
  computeTargetDisplayWidth,
  describeServedImageTier,
  formatImageFileSize,
  scalingFilterToCssImageRendering,
} from "../lib/viewerScale";
import { getWindowFullscreen, setWindowFullscreen } from "../services/window";
import type {
  ImageEntry,
  ImageScalingFilter,
  PageBookmark,
} from "../types/catalog";
import { AnimatedGifCanvas } from "./AnimatedGifCanvas";
import {
  AUTOSCROLL_SPEED_STEP,
  DEFAULT_AUTOSCROLL_SPEED,
  WebtoonStrip,
  clampAutoScrollSpeed,
} from "./WebtoonStrip";

export interface ViewerSessionState {
  readingMode: ReadingMode;
  readingDirection: ReadingDirection;
  fitMode: FitMode;
  isolateCover: boolean;
  scalingFilter: ImageScalingFilter;
  webtoonAutoScrollActive: boolean;
  webtoonAutoScrollSpeed: number;
  webtoonAutoAdvance: boolean;
}

interface ImageViewerProps {
  folderName: string;
  images: ImageEntry[];
  initialIndex: number;
  onClose: () => void;
  onPageChange?: (pageIndex: number, totalPages: number) => void;
  previousChapterName?: string | null;
  nextChapterName?: string | null;
  onPreviousChapter?: () => void;
  onNextChapter?: () => void;
  prefetchCache?: ImagePrefetchCache;
  defaultReadingMode?: ReadingMode;
  defaultReadingDirection?: ReadingDirection;
  defaultFitMode?: FitMode;
  defaultIsolateCover?: boolean;
  defaultScalingFilter?: ImageScalingFilter;
  defaultOpenFullscreen?: boolean;
  clickZonesEnabled?: boolean;
  clickZoneWidthPercent?: number;
  initialWebtoonAutoScrollActive?: boolean;
  initialWebtoonAutoScrollSpeed?: number;
  initialWebtoonAutoAdvance?: boolean;
  onSessionChange?: (session: ViewerSessionState) => void;
  prefetchEnabled?: boolean;
  prefetchBudgetMb?: number;
  onQuickCopyImage?: (image: ImageEntry) => void;
  bookmarks?: readonly PageBookmark[];
  onToggleBookmark?: (pageIndex: number, image: ImageEntry) => void;
  onUpdateBookmarkNote?: (
    pageIndex: number,
    image: ImageEntry,
    note: string,
  ) => void;
  customShortcuts?: Readonly<ShortcutMap>;
}

const FIT_OPTIONS: ReadonlyArray<{ mode: FitMode; label: string; keyHint: string }> = [
  { mode: "contain", label: "Écran", keyHint: "1" },
  { mode: "width", label: "Largeur", keyHint: "2" },
  { mode: "height", label: "Hauteur", keyHint: "3" },
  { mode: "actual", label: "1:1", keyHint: "4" },
];

const READING_MODE_OPTIONS: ReadonlyArray<{ mode: ReadingMode; label: string }> = [
  { mode: "single", label: "Simple" },
  { mode: "double", label: "Double" },
  { mode: "webtoon", label: "Webtoon" },
];

const SCALING_FILTER_OPTIONS: ReadonlyArray<{
  value: ImageScalingFilter;
  label: string;
}> = [
  { value: "smooth", label: "Lisse" },
  { value: "crisp", label: "Net" },
  { value: "pixelated", label: "Pixelisé" },
];

function getImageClassForFit(mode: FitMode): string {
  switch (mode) {
    case "contain":
      return "max-h-full max-w-full object-contain select-none";
    case "width":
      return "w-full h-auto max-w-none select-none";
    case "height":
      return "h-full w-auto max-w-none select-none";
    case "actual":
      return "max-w-none select-none";
  }
}

function getStageClassForFit(mode: FitMode): string {
  switch (mode) {
    case "contain":
      return "flex h-full w-full items-center justify-center overflow-hidden";
    case "width":
      return "flex h-full w-full items-start justify-center overflow-y-auto overflow-x-hidden";
    case "height":
      return "flex h-full w-full items-center justify-center overflow-x-auto overflow-y-hidden";
    case "actual":
      return "flex h-full w-full items-start justify-start overflow-auto";
  }
}

export function ImageViewer({
  folderName,
  images,
  initialIndex,
  onClose,
  onPageChange,
  previousChapterName,
  nextChapterName,
  onPreviousChapter,
  onNextChapter,
  prefetchCache,
  defaultReadingMode = "single",
  defaultReadingDirection = "rtl",
  defaultFitMode = "contain",
  defaultIsolateCover = true,
  defaultScalingFilter = "smooth",
  defaultOpenFullscreen = false,
  clickZonesEnabled = true,
  clickZoneWidthPercent = DEFAULT_CLICK_ZONE_WIDTH_PERCENT,
  initialWebtoonAutoScrollActive = false,
  initialWebtoonAutoScrollSpeed = DEFAULT_AUTOSCROLL_SPEED,
  initialWebtoonAutoAdvance = false,
  onSessionChange,
  prefetchEnabled = true,
  prefetchBudgetMb,
  onQuickCopyImage,
  bookmarks = [],
  onToggleBookmark,
  onUpdateBookmarkNote,
  customShortcuts = DEFAULT_SHORTCUTS,
}: ImageViewerProps) {
  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, images.length - 1)));
  const [pageIndex, setPageIndex] = useState(safeInitial);
  const [renderedPageIndex, setRenderedPageIndex] = useState(safeInitial);
  const [readingMode, setReadingMode] = useState<ReadingMode>(defaultReadingMode);
  const [readingDirection, setReadingDirection] = useState<ReadingDirection>(
    defaultReadingDirection,
  );
  const [isolateCover, setIsolateCover] = useState(defaultIsolateCover);
  const [scalingFilter, setScalingFilter] =
    useState<ImageScalingFilter>(defaultScalingFilter);
  const [fitMode, setFitMode] = useState<FitMode>(defaultFitMode);
  const [imageInfoOpen, setImageInfoOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const chromeHiddenManuallyRef = useRef(false);
  const [scrubPreview, setScrubPreview] =
    useState<ScrubberPreviewPosition | null>(null);
  const isScrubbingRef = useRef(false);
  const sliderTrackRef = useRef<HTMLDivElement | null>(null);
  const [thumbnailStripOpen, setThumbnailStripOpen] = useState(false);
  const activeThumbBtnRef = useRef<HTMLButtonElement | null>(null);
  const [webtoonJump, setWebtoonJump] = useState<{ index: number; token: number } | null>(() =>
    defaultReadingMode === "webtoon" ? { index: safeInitial, token: 0 } : null,
  );
  const [zoomState, setZoomState] = useState<ZoomPanState>(DEFAULT_ZOOM_STATE);
  const [isPanning, setIsPanning] = useState(false);
  const [gifPlaying, setGifPlaying] = useState(true);
  const [gifSpeed, setGifSpeed] = useState<GifPlaybackSpeed>(1);
  const [gifFrameIndex, setGifFrameIndex] = useState(0);
  const [gifFrameCount, setGifFrameCount] = useState(0);
  const [slideshowActive, setSlideshowActive] = useState(false);
  const [slideshowIntervalMs, setSlideshowIntervalMs] =
    useState<SlideshowIntervalMs>(3000);
  const [webtoonAutoScrollActive, setWebtoonAutoScrollActive] = useState(
    initialWebtoonAutoScrollActive,
  );
  const [webtoonAutoScrollSpeed, setWebtoonAutoScrollSpeed] = useState(
    initialWebtoonAutoScrollSpeed,
  );
  const [webtoonAutoAdvance, setWebtoonAutoAdvance] = useState(
    initialWebtoonAutoAdvance,
  );

  useEffect(() => {
    setScrubPreview(null);
    isScrubbingRef.current = false;
  }, [images]);

  useEffect(() => {
    if (!thumbnailStripOpen) return;
    const activeBtn = activeThumbBtnRef.current;
    if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
      activeBtn.scrollIntoView({
        inline: "center",
        block: "nearest",
        behavior: "smooth",
      });
    }
  }, [pageIndex, thumbnailStripOpen]);

  useEffect(() => {
    onSessionChange?.({
      readingMode,
      readingDirection,
      fitMode,
      isolateCover,
      scalingFilter,
      webtoonAutoScrollActive,
      webtoonAutoScrollSpeed,
      webtoonAutoAdvance,
    });
  }, [
    fitMode,
    isolateCover,
    onSessionChange,
    readingDirection,
    readingMode,
    scalingFilter,
    webtoonAutoAdvance,
    webtoonAutoScrollActive,
    webtoonAutoScrollSpeed,
  ]);
  const [holdLoupeActive, setHoldLoupeActive] = useState(false);
  const loupeOverlayRef = useRef<HTMLDivElement | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [noteDraft, setNoteDraft] = useState("");
  const [comfort, setComfort] = useState<ReadingComfortSettings>(() =>
    loadReadingComfort(folderName),
  );
  const [comfortOpen, setComfortOpen] = useState(false);
  const [cropByImageId, setCropByImageId] = useState<
    Record<string, MarginCropRect>
  >({});

  const updateComfort = useCallback(
    (updater: (prev: ReadingComfortSettings) => ReadingComfortSettings) => {
      setComfort((prev) => {
        const next = updater(prev);
        saveReadingComfort(next, folderName);
        return next;
      });
    },
    [folderName],
  );

  const comfortFilter = useMemo(() => buildComfortCssFilter(comfort), [comfort]);

  const currentBookmark = useMemo(
    () => bookmarks.find((b) => b.pageIndex === pageIndex) ?? null,
    [bookmarks, pageIndex],
  );
  const sortedBookmarkIndices = useMemo(
    () =>
      Array.from(new Set(bookmarks.map((b) => b.pageIndex)))
        .filter((idx) => idx >= 0 && idx < images.length)
        .sort((a, b) => a - b),
    [bookmarks, images.length],
  );
  const prevBookmarkIndex = useMemo(() => {
    for (let i = sortedBookmarkIndices.length - 1; i >= 0; i--) {
      if (sortedBookmarkIndices[i] < pageIndex) return sortedBookmarkIndices[i];
    }
    return null;
  }, [pageIndex, sortedBookmarkIndices]);
  const nextBookmarkIndex = useMemo(() => {
    for (const idx of sortedBookmarkIndices) {
      if (idx > pageIndex) return idx;
    }
    return null;
  }, [pageIndex, sortedBookmarkIndices]);

  useEffect(() => {
    setNoteDraft(currentBookmark?.note ?? "");
  }, [currentBookmark?.note, pageIndex]);

  useEffect(() => {
    const activeImage = images[pageIndex];
    if (!comfort.autoCropMargins || !activeImage) {
      return;
    }
    const targetId = activeImage.id;
    if (cropByImageId[targetId]) {
      return;
    }
    let active = true;
    void detectImageMargins(targetId)
      .then((rect) => {
        if (active) {
          setCropByImageId((prev) => ({ ...prev, [targetId]: rect }));
        }
      })
      .catch(() => {
        // Non-blocking fallback
      });
    return () => {
      active = false;
    };
  }, [comfort.autoCropMargins, cropByImageId, images, pageIndex]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const panOriginRef = useRef<{ x: number; y: number } | null>(null);
  const jumpSeqRef = useRef(1);
  const decodeSeqRef = useRef(0);
  const ownedCacheRef = useRef<ImagePrefetchCache | null>(null);
  const budgetBytes =
    prefetchBudgetMb !== undefined
      ? prefetchBudgetMb * 1024 * 1024
      : DEFAULT_PREFETCH_MEMORY_BUDGET_BYTES;
  if (!prefetchCache && !ownedCacheRef.current) {
    ownedCacheRef.current = new ImagePrefetchCache(budgetBytes);
  }
  const cache = prefetchCache ?? ownedCacheRef.current!;

  useEffect(() => {
    let active = true;
    if (defaultOpenFullscreen) {
      void setWindowFullscreen(true).then((actual) => {
        if (active) setIsFullscreen(actual);
      });
    } else {
      void getWindowFullscreen().then((actual) => {
        if (active && actual) setIsFullscreen(true);
      });
    }
    return () => {
      active = false;
    };
  }, [defaultOpenFullscreen]);

  const totalPages = images.length;

  const spreads = useMemo(
    () => buildDoublePageSpreads(images, { isolateCover }),
    [images, isolateCover],
  );

  const currentSpreadIndex = useMemo(
    () => findSpreadIndexForPage(spreads, pageIndex),
    [spreads, pageIndex],
  );

  const currentSpread = spreads[currentSpreadIndex] ?? null;

  const renderedSpreadIndex = useMemo(
    () => findSpreadIndexForPage(spreads, renderedPageIndex),
    [spreads, renderedPageIndex],
  );

  const renderedSpread = spreads[renderedSpreadIndex] ?? null;

  const displayedIndices = useMemo(() => {
    if (readingMode !== "double" || !renderedSpread) {
      return [renderedPageIndex];
    }
    return orderSpreadForDisplay(renderedSpread.indices, readingDirection);
  }, [renderedPageIndex, renderedSpread, readingDirection, readingMode]);

  const currentImage = images[pageIndex] ?? null;
  const renderedImage = images[renderedPageIndex] ?? currentImage;

  const goToPage = useCallback(
    (nextIndex: number) => {
      if (totalPages === 0) return;
      const clamped = Math.max(0, Math.min(nextIndex, totalPages - 1));
      setPageIndex(clamped);
      if (readingMode === "webtoon") {
        setWebtoonJump({ index: clamped, token: jumpSeqRef.current++ });
      } else if (stageRef.current) {
        stageRef.current.scrollTop = 0;
        stageRef.current.scrollLeft = 0;
      }
    },
    [readingMode, totalPages],
  );

  const stepPage = useCallback(
    (delta: -1 | 1) => {
      if (readingMode === "double") {
        const nextSpreadIdx = Math.max(
          0,
          Math.min(currentSpreadIndex + delta, spreads.length - 1),
        );
        const targetPage = spreads[nextSpreadIdx]?.indices[0];
        if (targetPage !== undefined) {
          goToPage(targetPage);
        }
        return;
      }
      goToPage(pageIndex + delta);
    },
    [currentSpreadIndex, goToPage, pageIndex, readingMode, spreads],
  );

  const handleReadingModeChange = useCallback(
    (nextMode: ReadingMode) => {
      setReadingMode(nextMode);
      if (nextMode === "webtoon") {
        setWebtoonJump({ index: pageIndex, token: jumpSeqRef.current++ });
      }
    },
    [pageIndex],
  );

  const toggleFullscreen = useCallback(
    async (explicit?: boolean) => {
      const target = explicit ?? !isFullscreen;
      const actual = await setWindowFullscreen(target);
      setIsFullscreen(actual);
      if (!actual) {
        chromeHiddenManuallyRef.current = false;
        setChromeVisible(true);
      }
    },
    [isFullscreen],
  );

  const handleClose = useCallback(async () => {
    if (isFullscreen) {
      await setWindowFullscreen(false);
      setIsFullscreen(false);
    }
    onClose();
  }, [isFullscreen, onClose]);

  // Stable viewport size used to pick `/view` width tiers (SHI-137).
  // When opening directly in fullscreen, start with screen dimensions so the first page
  // and its prefetched neighbors immediately request the fullscreen tier instead of 1280px.
  const [viewportSize, setViewportSize] = useState(() => {
    if (typeof window === "undefined") {
      return { width: 1920, height: 1080, dpr: 1 };
    }
    const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    if (defaultOpenFullscreen && window.screen?.width > 0 && window.screen?.height > 0) {
      return {
        width: Math.max(window.innerWidth || 0, window.screen.width),
        height: Math.max(window.innerHeight || 0, window.screen.height),
        dpr,
      };
    }
    return {
      width: window.innerWidth > 0 ? window.innerWidth : 1920,
      height: window.innerHeight > 0 ? window.innerHeight : 1080,
      dpr,
    };
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    let timer: number | null = null;
    const onResize = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(() => {
        timer = null;
        const nextWidth = window.innerWidth > 0 ? window.innerWidth : 1920;
        const nextHeight = window.innerHeight > 0 ? window.innerHeight : 1080;
        const nextDpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
        setViewportSize((prev) =>
          prev.width === nextWidth &&
          prev.height === nextHeight &&
          prev.dpr === nextDpr
            ? prev
            : { width: nextWidth, height: nextHeight, dpr: nextDpr },
        );
      }, 120);
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  // Actual rendered display width in physical pixels for the current fit/reading mode.
  // In `actual` (1:1) mode or for animated GIFs, always serve the original image.
  const resolveDisplayUrl = useCallback(
    (entry: ImageEntry): string => {
      if (fitMode === "actual" || entry.isAnimatedGif) {
        return getImageUrl(entry.id, entry);
      }
      const targetWidth = computeTargetDisplayWidth(
        entry,
        fitMode,
        readingMode,
        viewportSize.width,
        viewportSize.height,
        viewportSize.dpr,
      );
      return getViewImageUrl(entry.id, targetWidth, entry);
    },
    [fitMode, readingMode, viewportSize],
  );

  // Cancel abandoned `/view` prefetch generations when the viewer closes or switches folders
  useEffect(() => {
    return () => {
      void cancelPendingViews([]).catch(() => {});
    };
  }, [images]);

  // Decode target page/spread off-screen before committing display; ignore stale out-of-order decodes
  useEffect(() => {
    if (totalPages === 0 || readingMode === "webtoon") {
      return;
    }

    const targetIndices =
      readingMode === "double" && currentSpread ? currentSpread.indices : [pageIndex];
    const targetEntries = targetIndices
      .map((idx) => images[idx])
      .filter((entry): entry is ImageEntry => Boolean(entry));

    if (targetEntries.length === 0) {
      return;
    }

    const seq = ++decodeSeqRef.current;

    const allAlreadyDecoded = targetEntries.every((entry) =>
      cache.isDecoded(resolveDisplayUrl(entry)),
    );
    if (allAlreadyDecoded) {
      setRenderedPageIndex(pageIndex);
      return;
    }

    void Promise.all(
      targetEntries.map((entry) =>
        cache.ensureDecoded(
          resolveDisplayUrl(entry),
          estimateDecodedImageBytes(entry.width, entry.height, entry.sizeBytes),
          entry.isAnimatedGif,
        ),
      ),
    ).then(() => {
      if (seq === decodeSeqRef.current) {
        setRenderedPageIndex(pageIndex);
      }
    });
  }, [cache, currentSpread, images, pageIndex, readingMode, resolveDisplayUrl, totalPages]);

  // Sync memory-bounded prefetch window (+1, +2, -1, +3, +4, -2), cancelling stale pages and skipping animated GIFs
  useEffect(() => {
    if (totalPages === 0 || !prefetchEnabled) return;
    const neighborIndices = computePrefetchOrder(pageIndex, totalPages, 4, 2);
    const activeIndices =
      readingMode === "double" && currentSpread ? currentSpread.indices : [pageIndex];
    const combined = [...activeIndices, ...neighborIndices];

    const candidates: PrefetchCandidate[] = [];
    const keepIds: string[] = [];
    const seen = new Set<number>();
    for (const idx of combined) {
      if (seen.has(idx)) continue;
      seen.add(idx);
      const entry = images[idx];
      if (!entry) continue;
      keepIds.push(entry.id);
      candidates.push({
        url: resolveDisplayUrl(entry),
        estimatedBytes: estimateDecodedImageBytes(
          entry.width,
          entry.height,
          entry.sizeBytes,
        ),
        isAnimatedGif: entry.isAnimatedGif,
      });
    }

    cache.syncWindow(candidates);

    // Cancel any abandoned `/view` decodes outside the active + prefetch window (SHI-137).
    const cancelTimer = window.setTimeout(() => {
      void cancelPendingViews(keepIds).catch(() => {});
    }, 80);
    return () => {
      window.clearTimeout(cancelTimer);
    };
  }, [
    cache,
    currentSpread,
    images,
    pageIndex,
    prefetchEnabled,
    readingMode,
    resolveDisplayUrl,
    totalPages,
  ]);

  useEffect(() => {
    const owned = ownedCacheRef.current;
    return () => {
      owned?.clear();
    };
  }, []);

  // Hold-key magnifying glass (L): zooms the area under the cursor without altering page zoom (SHI-73)
  useEffect(() => {
    const onKeyDownLoupe = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (event.key === "l" || event.key === "L") {
        setHoldLoupeActive(true);
      }
    };
    const onKeyUpLoupe = (event: KeyboardEvent) => {
      if (event.key === "l" || event.key === "L") {
        setHoldLoupeActive(false);
      }
    };
    const onBlur = () => setHoldLoupeActive(false);
    window.addEventListener("keydown", onKeyDownLoupe);
    window.addEventListener("keyup", onKeyUpLoupe);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDownLoupe);
      window.removeEventListener("keyup", onKeyUpLoupe);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const updateHoldLoupeVisual = useCallback(
    (clientX: number, clientY: number) => {
      const overlay = loupeOverlayRef.current;
      const stage = stageRef.current;
      if (!overlay || !stage) return;
      const stageRect = stage.getBoundingClientRect();
      const localX = clientX - stageRect.left;
      const localY = clientY - stageRect.top;
      const lensSize = 220;
      const half = lensSize / 2;
      overlay.style.transform = `translate3d(${Math.round(localX - half)}px, ${Math.round(localY - half)}px, 0)`;

      const imgEl = stage.querySelector("img");
      const imgRect = imgEl?.getBoundingClientRect();
      if (imgRect && imgRect.width > 0 && imgRect.height > 0) {
        const loupeScale = 2.5;
        const relX = (clientX - imgRect.left) / imgRect.width;
        const relY = (clientY - imgRect.top) / imgRect.height;
        const bgW = imgRect.width * loupeScale;
        const bgH = imgRect.height * loupeScale;
        const bgX = half - relX * bgW;
        const bgY = half - relY * bgH;
        overlay.style.backgroundSize = `${Math.round(bgW)}px ${Math.round(bgH)}px`;
        overlay.style.backgroundPosition = `${Math.round(bgX)}px ${Math.round(bgY)}px`;
      }
    },
    [],
  );

  useEffect(() => {
    if (!holdLoupeActive) return;
    updateHoldLoupeVisual(pointerPosRef.current.x, pointerPosRef.current.y);
  }, [holdLoupeActive, updateHoldLoupeVisual, pageIndex]);

  useEffect(() => {
    if (readingMode !== "webtoon" && webtoonAutoScrollActive) {
      setWebtoonAutoScrollActive(false);
    }
  }, [readingMode, webtoonAutoScrollActive]);

  const adjustWebtoonSpeed = useCallback((delta: number) => {
    setWebtoonAutoScrollSpeed((prev) => clampAutoScrollSpeed(prev + delta));
  }, []);

  const handleWebtoonReachEnd = useCallback(() => {
    if (webtoonAutoAdvance && onNextChapter) {
      onNextChapter();
    } else {
      setWebtoonAutoScrollActive(false);
    }
  }, [onNextChapter, webtoonAutoAdvance]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      const isEditable =
        tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (readingMode === "webtoon" && !isEditable && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key === "a" || event.key === "A" || event.key === " ") {
          event.preventDefault();
          setWebtoonAutoScrollActive((prev) => !prev);
          return;
        }
        if (webtoonAutoScrollActive) {
          if (event.key === "ArrowDown" || event.key === "+" || event.key === "=") {
            event.preventDefault();
            adjustWebtoonSpeed(AUTOSCROLL_SPEED_STEP);
            return;
          }
          if (event.key === "ArrowUp" || event.key === "-") {
            event.preventDefault();
            adjustWebtoonSpeed(-AUTOSCROLL_SPEED_STEP);
            return;
          }
        }
      }
      const action = resolveViewerKeyAction(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          targetTagName: target?.tagName,
        },
        customShortcuts,
      );
      if (!action) return;

      event.preventDefault();
      // In Manga RTL double-page mode, ArrowLeft moves forward and ArrowRight moves backward
      const rtlArrowSwap =
        readingMode === "double" &&
        readingDirection === "rtl" &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight");

      switch (action) {
        case "next":
          stepPage(rtlArrowSwap ? -1 : 1);
          break;
        case "prev":
          stepPage(rtlArrowSwap ? 1 : -1);
          break;
        case "first":
          goToPage(0);
          break;
        case "last":
          goToPage(totalPages - 1);
          break;
        case "zoom-in": {
          const vw = stageRef.current?.clientWidth || 1280;
          const vh = stageRef.current?.clientHeight || 720;
          setZoomState((prev) => zoomAtPoint(prev, prev.scale * 1.25, 0, 0, vw, vh));
          break;
        }
        case "zoom-out": {
          const vw = stageRef.current?.clientWidth || 1280;
          const vh = stageRef.current?.clientHeight || 720;
          setZoomState((prev) => zoomAtPoint(prev, prev.scale / 1.25, 0, 0, vw, vh));
          break;
        }
        case "toggle-fullscreen":
          void toggleFullscreen();
          break;
        case "cycle-reading-mode": {
          const nextMode: ReadingMode =
            readingMode === "single"
              ? "double"
              : readingMode === "double"
                ? "webtoon"
                : "single";
          handleReadingModeChange(nextMode);
          break;
        }
        case "toggle-bookmark":
          if (currentImage && onToggleBookmark) {
            onToggleBookmark(pageIndex, currentImage);
          }
          break;
        case "quick-copy":
          if (currentImage && onQuickCopyImage) {
            onQuickCopyImage(currentImage);
          }
          break;
        case "toggle-comfort-panel":
          setComfortOpen((prev) => !prev);
          break;
        case "toggle-image-info":
          setImageInfoOpen((prev) => !prev);
          break;
        case "toggle-margin-crop":
          updateComfort((prev) => ({
            ...prev,
            autoCropMargins: !prev.autoCropMargins,
          }));
          break;
        case "toggle-night-mode":
          updateComfort((prev) => ({
            ...prev,
            nightMode: !prev.nightMode,
          }));
          break;
        case "fit-contain":
          setFitMode("contain");
          break;
        case "fit-width":
          setFitMode("width");
          break;
        case "fit-height":
          setFitMode("height");
          break;
        case "fit-actual":
          setFitMode("actual");
          break;
        case "escape":
          if (isFullscreen) {
            void toggleFullscreen(false);
          } else {
            onClose();
          }
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    currentImage,
    goToPage,
    handleReadingModeChange,
    isFullscreen,
    onClose,
    onToggleBookmark,
    pageIndex,
    readingDirection,
    readingMode,
    stepPage,
    toggleFullscreen,
    totalPages,
    updateComfort,
    webtoonAutoScrollActive,
    adjustWebtoonSpeed,
    customShortcuts,
    onQuickCopyImage,
  ]);

  const wheelAccumRef = useRef(0);
  const wheelLastAtRef = useRef(0);

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (readingMode === "webtoon") {
      return;
    }
    if (event.ctrlKey || zoomState.scale > 1) {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
      applyZoom(zoomState.scale * factor, event.clientX, event.clientY);
      return;
    }
    if (fitMode === "width" || fitMode === "actual") {
      return;
    }
    const now = Date.now();
    if (
      now - wheelLastAtRef.current > 200 ||
      (wheelAccumRef.current !== 0 &&
        Math.sign(event.deltaY) !== Math.sign(wheelAccumRef.current))
    ) {
      wheelAccumRef.current = 0;
    }
    wheelLastAtRef.current = now;
    wheelAccumRef.current += event.deltaY;

    const WHEEL_PAGE_THRESHOLD = 60;
    if (wheelAccumRef.current >= WHEEL_PAGE_THRESHOLD) {
      wheelAccumRef.current = 0;
      stepPage(1);
    } else if (wheelAccumRef.current <= -WHEEL_PAGE_THRESHOLD) {
      wheelAccumRef.current = 0;
      stepPage(-1);
    }
  };

  const reportedPageIndex =
    readingMode === "double" && currentSpread
      ? currentSpread.indices[currentSpread.indices.length - 1]
      : pageIndex;

  useEffect(() => {
    if (totalPages > 0) {
      onPageChange?.(reportedPageIndex, totalPages);
    }
  }, [onPageChange, reportedPageIndex, totalPages]);

  // Reset zoom/pan and GIF frame index when changing page or fit mode
  useEffect(() => {
    setZoomState(DEFAULT_ZOOM_STATE);
    setGifFrameIndex(0);
    setGifPlaying(true);
  }, [fitMode, pageIndex, readingMode]);

  // Slideshow automatic page advancement
  useEffect(() => {
    if (!slideshowActive || totalPages <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setPageIndex((prev) => {
        const next = computeNextSlideshowPage(prev, totalPages);
        if (next === null) {
          setSlideshowActive(false);
          return prev;
        }
        return next;
      });
    }, slideshowIntervalMs);
    return () => window.clearInterval(timer);
  }, [slideshowActive, slideshowIntervalMs, totalPages]);

  const applyZoom = useCallback(
    (nextScale: number, pointerX?: number, pointerY?: number) => {
      const rect = stageRef.current?.getBoundingClientRect();
      const vw = rect?.width || 1280;
      const vh = rect?.height || 800;
      const px = pointerX !== undefined && rect ? pointerX - rect.left : vw / 2;
      const py = pointerY !== undefined && rect ? pointerY - rect.top : vh / 2;
      setZoomState((prev) => zoomAtPoint(prev, nextScale, px, py, vw, vh));
    },
    [],
  );

  const handleToggleLoupe = useCallback(() => {
    setZoomState((prev) =>
      prev.scale > 1
        ? DEFAULT_ZOOM_STATE
        : { scale: LOUPE_ZOOM, x: 0, y: 0 },
    );
  }, []);

  const pointerDownOriginRef = useRef<{ x: number; y: number } | null>(null);
  const didDragRef = useRef(false);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 0) {
      pointerDownOriginRef.current = { x: event.clientX, y: event.clientY };
      didDragRef.current = false;
    }
    if (zoomState.scale <= 1 || event.button !== 0) return;
    event.preventDefault();
    panOriginRef.current = { x: event.clientX, y: event.clientY };
    setIsPanning(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    pointerPosRef.current = { x: event.clientX, y: event.clientY };
    if (pointerDownOriginRef.current) {
      const distX = event.clientX - pointerDownOriginRef.current.x;
      const distY = event.clientY - pointerDownOriginRef.current.y;
      if (distX * distX + distY * distY > 36) {
        didDragRef.current = true;
      }
    }
    if (holdLoupeActive) {
      updateHoldLoupeVisual(event.clientX, event.clientY);
    }
    if (!isPanning || !panOriginRef.current) return;
    const dx = event.clientX - panOriginRef.current.x;
    const dy = event.clientY - panOriginRef.current.y;
    panOriginRef.current = { x: event.clientX, y: event.clientY };
    const rect = stageRef.current?.getBoundingClientRect();
    const vw = rect?.width || 1280;
    const vh = rect?.height || 800;
    setZoomState((prev) => panByDelta(prev, dx, dy, vw, vh));
  };

  const handlePointerUp = () => {
    pointerDownOriginRef.current = null;
    panOriginRef.current = null;
    setIsPanning(false);
  };

  const handleStageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const action = resolveClickZoneAction({
      clientX: event.clientX,
      rectLeft: rect.left,
      rectWidth: rect.width,
      zoneWidthPercent: clickZoneWidthPercent,
      readingMode,
      readingDirection,
      isZoomed: zoomState.scale > 1,
      enabled: clickZonesEnabled,
    });
    if (action === "next") {
      stepPage(1);
    } else if (action === "prev") {
      stepPage(-1);
    } else if (action === "toggle-chrome") {
      setChromeVisible((prev) => {
        const next = !prev;
        chromeHiddenManuallyRef.current = !next;
        return next;
      });
    }
  };

  if (!currentImage) {
    return null;
  }

  const barsOpacity = !chromeVisible
    ? "opacity-0 pointer-events-none"
    : "opacity-100";

  const hasAnimatedGifOnScreen = displayedIndices.some(
    (idx) => images[idx]?.isAnimatedGif,
  );

  const canGoPrev =
    readingMode === "double" ? currentSpreadIndex > 0 : pageIndex > 0;
  const canGoNext =
    readingMode === "double"
      ? currentSpreadIndex < spreads.length - 1
      : pageIndex < totalPages - 1;

  const pageCounterText =
    readingMode === "double" && currentSpread && currentSpread.indices.length === 2
      ? `${currentSpread.indices[0] + 1}–${currentSpread.indices[1] + 1} / ${totalPages}`
      : `${pageIndex + 1} / ${totalPages}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Visionneuse — ${folderName}`}
      data-viewer-surface="dark"
      data-fullscreen={isFullscreen ? "true" : "false"}
      data-fit-mode={fitMode}
      data-reading-mode={readingMode}
      data-reading-direction={readingDirection}
      onMouseMove={() => {
        if (isFullscreen && !chromeVisible && !chromeHiddenManuallyRef.current) {
          setChromeVisible(true);
        }
      }}
      onMouseLeave={() => {
        if (isFullscreen) {
          setChromeVisible(false);
        }
      }}
      className="fixed inset-0 z-50 flex flex-col bg-black text-zinc-100"
    >
      <header
        className={`absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-black/90 via-black/75 to-transparent px-4 py-3 transition-opacity duration-200 ${barsOpacity}`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => void handleClose()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900/90 px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-zinc-500 hover:bg-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Retour
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-semibold text-white">
                {folderName}
              </p>
              {hasAnimatedGifOnScreen && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
                  <Film className="h-3 w-3" aria-hidden="true" />
                  GIF animé
                </span>
              )}
              {readingMode === "double" && currentSpread?.isWide && (
                <span className="inline-flex shrink-0 items-center rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                  Planche double
                </span>
              )}
            </div>
            <p className="truncate text-xs text-zinc-400">{currentImage.name}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Mode de lecture"
            className="flex items-center rounded-lg border border-zinc-700/80 bg-zinc-900/90 p-0.5"
          >
            {READING_MODE_OPTIONS.map((opt) => {
              const active = readingMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleReadingModeChange(opt.mode)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? "bg-rose-600 text-white"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  {opt.mode === "single" && (
                    <Square className="h-3 w-3" aria-hidden="true" />
                  )}
                  {opt.mode === "double" && (
                    <Columns2 className="h-3 w-3" aria-hidden="true" />
                  )}
                  {opt.mode === "webtoon" && (
                    <GalleryVertical className="h-3 w-3" aria-hidden="true" />
                  )}
                  {opt.label}
                </button>
              );
            })}
          </div>

          {readingMode === "double" && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={
                  readingDirection === "rtl"
                    ? "Sens Manga droite vers gauche (passer en BD)"
                    : "Sens BD gauche vers droite (passer en Manga)"
                }
                onClick={() =>
                  setReadingDirection((prev) => (prev === "rtl" ? "ltr" : "rtl"))
                }
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/90 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:text-white"
              >
                <BookOpen className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                {readingDirection === "rtl" ? "Manga (←)" : "BD (→)"}
              </button>

              <button
                type="button"
                aria-pressed={isolateCover}
                onClick={() => setIsolateCover((prev) => !prev)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  isolateCover
                    ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                    : "border-zinc-700/80 bg-zinc-900/90 text-zinc-300 hover:text-white"
                }`}
              >
                Couverture seule
              </button>
            </div>
          )}

          {readingMode !== "webtoon" && (
            <div
              role="group"
              aria-label="Mode d'ajustement"
              className="flex items-center rounded-lg border border-zinc-700/80 bg-zinc-900/90 p-0.5"
            >
              {FIT_OPTIONS.map((opt) => {
                const active = fitMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    aria-pressed={active}
                    title={`${opt.label} (${opt.keyHint})`}
                    onClick={() => setFitMode(opt.mode)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? "bg-rose-600 text-white"
                        : "text-zinc-300 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}

          {readingMode !== "webtoon" && (
            <div
              role="group"
              aria-label="Zoom"
              className="flex items-center rounded-lg border border-zinc-700/80 bg-zinc-900/90 p-0.5"
            >
              <button
                type="button"
                aria-label="Dézoomer"
                onClick={() => applyZoom(zoomState.scale / 1.25)}
                className="rounded-md p-1 text-zinc-300 transition hover:text-white"
              >
                <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Réinitialiser le zoom"
                onClick={() => setZoomState(DEFAULT_ZOOM_STATE)}
                className="min-w-[44px] rounded-md px-1.5 py-1 text-xs font-medium text-zinc-200 tabular-nums transition hover:text-white"
              >
                {Math.round(zoomState.scale * 100)}%
              </button>
              <button
                type="button"
                aria-label="Zoomer"
                onClick={() => applyZoom(zoomState.scale * 1.25)}
                className="rounded-md p-1 text-zinc-300 transition hover:text-white"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Loupe rapide"
                aria-pressed={zoomState.scale > 1}
                onClick={handleToggleLoupe}
                className={`rounded-md p-1 transition ${
                  zoomState.scale > 1
                    ? "bg-rose-600 text-white"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {readingMode === "webtoon" ? (
            <div
              role="group"
              aria-label="Défilement automatique Webtoon"
              className="flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/90 p-0.5"
            >
              <button
                type="button"
                aria-pressed={webtoonAutoScrollActive}
                aria-label={
                  webtoonAutoScrollActive
                    ? "Mettre en pause le défilement automatique"
                    : "Démarrer le défilement automatique"
                }
                title="Défilement automatique (A ou Espace)"
                onClick={() => setWebtoonAutoScrollActive((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                  webtoonAutoScrollActive
                    ? "bg-emerald-600 text-white"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                {webtoonAutoScrollActive ? (
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden md:inline">Auto-scroll</span>
              </button>
              <button
                type="button"
                aria-label="Ralentir le défilement"
                onClick={() => adjustWebtoonSpeed(-AUTOSCROLL_SPEED_STEP)}
                className="rounded px-1.5 py-0.5 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white"
              >
                −
              </button>
              <span
                aria-label="Vitesse de défilement"
                className="min-w-[54px] text-center text-[11px] text-zinc-200 tabular-nums"
              >
                {webtoonAutoScrollSpeed} px/s
              </span>
              <button
                type="button"
                aria-label="Accélérer le défilement"
                onClick={() => adjustWebtoonSpeed(AUTOSCROLL_SPEED_STEP)}
                className="rounded px-1.5 py-0.5 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white"
              >
                +
              </button>
              {onNextChapter && (
                <button
                  type="button"
                  aria-pressed={webtoonAutoAdvance}
                  title="Enchaîner automatiquement sur le chapitre suivant en fin de bande"
                  onClick={() => setWebtoonAutoAdvance((prev) => !prev)}
                  className={`rounded px-1.5 py-1 text-[11px] transition ${
                    webtoonAutoAdvance
                      ? "bg-indigo-600 text-white"
                      : "text-zinc-400 hover:bg-zinc-800 hover:text-white"
                  }`}
                >
                  Suite auto
                </button>
              )}
            </div>
          ) : (
            <div
              role="group"
              aria-label="Diaporama"
              className="flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/90 p-0.5"
            >
              <button
                type="button"
                aria-pressed={slideshowActive}
                aria-label={
                  slideshowActive ? "Arrêter le diaporama" : "Démarrer le diaporama"
                }
                onClick={() => setSlideshowActive((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                  slideshowActive
                    ? "bg-rose-600 text-white"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                {slideshowActive ? (
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden md:inline">Diaporama</span>
              </button>
              <select
                aria-label="Intervalle du diaporama"
                value={slideshowIntervalMs}
                onChange={(e) =>
                  setSlideshowIntervalMs(
                    Number(e.target.value) as SlideshowIntervalMs,
                  )
                }
                className="rounded bg-zinc-950 px-1.5 py-1 text-[11px] text-zinc-200 focus:outline-none"
              >
                {SLIDESHOW_INTERVALS_MS.map((ms) => (
                  <option key={ms} value={ms}>
                    {ms / 1000}s
                  </option>
                ))}
              </select>
            </div>
          )}

          {onToggleBookmark && currentImage && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={Boolean(currentBookmark)}
                aria-label={
                  currentBookmark
                    ? "Retirer le marque-page de cette page"
                    : "Ajouter un marque-page sur cette page"
                }
                title="Marque-page (B)"
                onClick={() => onToggleBookmark(pageIndex, currentImage)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  currentBookmark
                    ? "border-amber-500/70 bg-amber-500/20 text-amber-200"
                    : "border-zinc-700/80 bg-zinc-900/90 text-zinc-100 hover:border-amber-500/60 hover:text-white"
                }`}
              >
                <Bookmark
                  className={`h-3.5 w-3.5 ${
                    currentBookmark
                      ? "fill-amber-400 text-amber-400"
                      : "text-amber-400"
                  }`}
                  aria-hidden="true"
                />
                <span className="hidden lg:inline">
                  {currentBookmark ? "Marquée" : "Marquer"}
                </span>
              </button>
              {currentBookmark && onUpdateBookmarkNote && (
                <input
                  type="text"
                  aria-label="Note du marque-page"
                  value={noteDraft}
                  placeholder="Ajouter une note…"
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onBlur={() => {
                    if (noteDraft.trim() !== (currentBookmark.note ?? "")) {
                      onUpdateBookmarkNote(pageIndex, currentImage, noteDraft);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  className="w-36 rounded-lg border border-amber-500/50 bg-zinc-900/95 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
                />
              )}
            </div>
          )}

          {onQuickCopyImage && currentImage && (
            <button
              type="button"
              aria-label="Copie rapide de l'image"
              title="Copier rapidement cette image dans le dossier configuré"
              onClick={() => onQuickCopyImage(currentImage)}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/90 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-rose-500/70 hover:text-white"
            >
              <Zap className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span className="hidden lg:inline">Copie rapide</span>
            </button>
          )}

          <button
            type="button"
            aria-pressed={imageInfoOpen}
            aria-label="Détails de l'image"
            title="Afficher / masquer les détails de l'image (I)"
            onClick={() => setImageInfoOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              imageInfoOpen
                ? "border-sky-500/70 bg-sky-500/20 text-sky-200"
                : "border-zinc-700/80 bg-zinc-900/90 text-zinc-100 hover:border-zinc-500 hover:text-white"
            }`}
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">Détails</span>
          </button>

          <button
            type="button"
            aria-expanded={comfortOpen}
            aria-label="Confort de lecture"
            title="Confort de lecture : marges, luminosité, mode nuit (C)"
            onClick={() => setComfortOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              comfortOpen || comfort.nightMode || comfort.autoCropMargins
                ? "border-rose-500/70 bg-rose-500/20 text-rose-200"
                : "border-zinc-700/80 bg-zinc-900/90 text-zinc-100 hover:border-zinc-500 hover:text-white"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">Confort</span>
          </button>

          <button
            type="button"
            aria-label={isFullscreen ? "Quitter le plein écran" : "Plein écran"}
            title={
              isFullscreen
                ? "Quitter le plein écran (F11 / Échap)"
                : "Plein écran (F11)"
            }
            onClick={() => void toggleFullscreen()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900/90 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-zinc-500 hover:bg-zinc-800"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {isFullscreen ? "Fenêtré" : "Plein écran"}
            </span>
          </button>
        </div>
      </header>

      {comfortOpen && (
        <div
          role="region"
          aria-label="Panneau de confort de lecture"
          className="absolute top-14 right-4 z-30 w-72 rounded-xl border border-zinc-700/90 bg-zinc-950/95 p-4 text-xs text-zinc-200 shadow-2xl backdrop-blur-md"
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="font-semibold text-white">Confort de lecture</span>
            <button
              type="button"
              onClick={() => updateComfort(() => ({ ...DEFAULT_READING_COMFORT }))}
              className="rounded px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-white"
            >
              Réinitialiser
            </button>
          </div>
          <div className="space-y-3">
            <label className="flex cursor-pointer items-center justify-between gap-2">
              <span>Rognage auto des marges (M)</span>
              <input
                type="checkbox"
                checked={comfort.autoCropMargins}
                onChange={(e) =>
                  updateComfort((prev) => ({
                    ...prev,
                    autoCropMargins: e.target.checked,
                  }))
                }
                className="accent-rose-500"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2">
              <span>Mode nuit doux (N)</span>
              <input
                type="checkbox"
                checked={comfort.nightMode}
                onChange={(e) =>
                  updateComfort((prev) => ({
                    ...prev,
                    nightMode: e.target.checked,
                  }))
                }
                className="accent-rose-500"
              />
            </label>
            <label className="block">
              <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                <span>Luminosité</span>
                <span className="tabular-nums">{comfort.brightness}%</span>
              </div>
              <input
                type="range"
                min={60}
                max={140}
                value={comfort.brightness}
                aria-label="Luminosité"
                onChange={(e) =>
                  updateComfort((prev) => ({
                    ...prev,
                    brightness: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-rose-500"
              />
            </label>
            <label className="block">
              <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                <span>Contraste</span>
                <span className="tabular-nums">{comfort.contrast}%</span>
              </div>
              <input
                type="range"
                min={70}
                max={150}
                value={comfort.contrast}
                aria-label="Contraste"
                onChange={(e) =>
                  updateComfort((prev) => ({
                    ...prev,
                    contrast: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-rose-500"
              />
            </label>
            <label className="block">
              <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                <span>Teinte chaude</span>
                <span className="tabular-nums">{comfort.warmth}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                value={comfort.warmth}
                aria-label="Teinte chaude"
                onChange={(e) =>
                  updateComfort((prev) => ({
                    ...prev,
                    warmth: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-amber-500"
              />
            </label>
            <div className="border-t border-zinc-800 pt-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                <span>Rendu à l&apos;agrandissement (série)</span>
              </div>
              <div
                role="group"
                aria-label="Rendu à l'agrandissement"
                className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 p-0.5"
              >
                {SCALING_FILTER_OPTIONS.map((opt) => {
                  const active = scalingFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setScalingFilter(opt.value)}
                      className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                        active
                          ? "bg-rose-600 text-white"
                          : "text-zinc-300 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {imageInfoOpen && currentImage && (() => {
        const tierInfo = describeServedImageTier(
          currentImage,
          fitMode,
          readingMode,
          viewportSize.width,
          viewportSize.height,
          viewportSize.dpr,
        );
        const isCurrentLoaded =
          readingMode === "webtoon" || pageIndex === renderedPageIndex;
        const isOriginalLoaded = tierInfo.kind === "original" && isCurrentLoaded;
        const scalingLabel =
          SCALING_FILTER_OPTIONS.find((opt) => opt.value === scalingFilter)
            ?.label ?? "Lisse";
        return (
          <aside
            data-testid="viewer-image-info-hud"
            aria-label="Détails de l'image"
            className="absolute top-14 left-4 z-30 w-72 rounded-xl border border-zinc-700/90 bg-zinc-950/92 p-3.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-md"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-white" title={currentImage.name}>
                {currentImage.name}
              </span>
              {isOriginalLoaded ? (
                <span
                  data-testid="image-info-original-badge"
                  className="shrink-0 rounded-full border border-emerald-500/50 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200"
                >
                  Original chargé
                </span>
              ) : tierInfo.kind === "original" ? (
                <span className="shrink-0 rounded-full border border-zinc-600 bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300">
                  Chargement…
                </span>
              ) : (
                <span
                  data-testid="image-info-variant-badge"
                  className="shrink-0 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200"
                >
                  Variante réduite
                </span>
              )}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
              <dt className="text-zinc-400">Dimensions</dt>
              <dd className="text-right font-medium text-zinc-100 tabular-nums">
                {currentImage.width && currentImage.height
                  ? `${currentImage.width} × ${currentImage.height} px`
                  : "Inconnues"}
              </dd>
              <dt className="text-zinc-400">Poids</dt>
              <dd className="text-right font-medium text-zinc-100 tabular-nums">
                {formatImageFileSize(currentImage.sizeBytes)}
              </dd>
              <dt className="text-zinc-400">Format</dt>
              <dd className="text-right font-medium text-zinc-100">
                {currentImage.extension.toUpperCase()}
                {currentImage.isAnimatedGif ? " (GIF animé)" : ""}
              </dd>
              <dt className="text-zinc-400">Palier servi</dt>
              <dd className="text-right font-medium text-zinc-100">
                {tierInfo.kind === "original"
                  ? tierInfo.reason === "actual"
                    ? "Original (1:1)"
                    : tierInfo.reason === "gif"
                      ? "Original (GIF animé)"
                      : `Original (≤ ${tierInfo.tierWidthPx} px)`
                  : `Variante réduite (${tierInfo.tierWidthPx} px)`}
              </dd>
              <dt className="text-zinc-400">Agrandissement</dt>
              <dd className="text-right font-medium text-zinc-100">
                {scalingLabel}
              </dd>
            </dl>
            {tierInfo.kind === "variant" && readingMode !== "webtoon" && (
              <button
                type="button"
                onClick={() => setFitMode("actual")}
                className="mt-2.5 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-rose-500/60 hover:text-white"
              >
                Charger l&apos;original (1:1)
              </button>
            )}
          </aside>
        );
      })()}

      {readingMode === "webtoon" ? (
        <div
          data-testid="viewer-webtoon-stage"
          data-scaling-filter={scalingFilter}
          onClick={handleStageClick}
          className="relative flex-1 overflow-hidden"
          style={comfortFilter ? { filter: comfortFilter } : undefined}
        >
          <WebtoonStrip
            folderName={folderName}
            images={images}
            jumpTarget={webtoonJump}
            fullWidth={fitMode === "width"}
            scalingFilter={scalingFilter}
            onActivePageChange={setPageIndex}
            onDoubleClick={() => void toggleFullscreen()}
            autoScrollActive={webtoonAutoScrollActive}
            autoScrollSpeedPxPerSec={webtoonAutoScrollSpeed}
            onAutoScrollPause={() => setWebtoonAutoScrollActive(false)}
            onAutoScrollSpeedDelta={adjustWebtoonSpeed}
            onAutoScrollReachEnd={handleWebtoonReachEnd}
          />
        </div>
      ) : (
        <div
          ref={stageRef}
          data-testid="viewer-stage"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          onClick={handleStageClick}
          onDoubleClick={() => void toggleFullscreen()}
          className={`relative flex-1 ${getStageClassForFit(fitMode)} ${
            zoomState.scale > 1
              ? isPanning
                ? "cursor-grabbing"
                : "cursor-grab"
              : ""
          }`}
        >
          <div
            data-testid="viewer-zoom-layer"
            data-night-mode={comfort.nightMode ? "true" : "false"}
            data-auto-crop={comfort.autoCropMargins ? "true" : "false"}
            data-scaling-filter={scalingFilter}
            style={{
              ...(comfort.autoCropMargins
                ? buildCropStyle(cropByImageId[currentImage.id])
                : {}),
              ...(zoomState.scale > 1
                ? {
                    transform: `translate3d(${zoomState.x}px, ${zoomState.y}px, 0) scale(${zoomState.scale})`,
                    transformOrigin: "center center",
                  }
                : {}),
              ...(comfortFilter ? { filter: comfortFilter } : {}),
            }}
            className="flex h-full w-full items-center justify-center"
          >
            {readingMode === "double" ? (
              <div
                data-testid="double-page-spread"
                className="flex h-full w-full items-center justify-center gap-0.5"
              >
                {displayedIndices.map((idx) => {
                  const img = images[idx];
                  if (!img) return null;
                  const isPair = displayedIndices.length === 2;
                  return (
                    <img
                      key={img.id}
                      src={resolveDisplayUrl(img)}
                      alt={`${folderName} — ${img.name}`}
                      decoding="async"
                      fetchPriority="high"
                      draggable={false}
                      style={{
                        imageRendering:
                          scalingFilterToCssImageRendering(scalingFilter),
                      }}
                      className={
                        isPair
                          ? "max-h-full max-w-[50%] object-contain select-none"
                          : getImageClassForFit(fitMode)
                      }
                    />
                  );
                })}
              </div>
            ) : renderedImage ? (
              renderedImage.isAnimatedGif ? (
                <AnimatedGifCanvas
                  key={renderedImage.id}
                  src={resolveDisplayUrl(renderedImage)}
                  alt={`${folderName} — ${renderedImage.name}`}
                  className={getImageClassForFit(fitMode)}
                  playing={gifPlaying}
                  speed={gifSpeed}
                  frameIndex={gifFrameIndex}
                  onFrameCountChange={setGifFrameCount}
                  onFrameIndexChange={setGifFrameIndex}
                />
              ) : pageIndex !== renderedPageIndex &&
                currentImage &&
                !currentImage.isAnimatedGif ? (
                <img
                  key={`preview-${currentImage.id}`}
                  data-testid="viewer-instant-preview"
                  src={getThumbnailUrl(currentImage.id, "grid", currentImage)}
                  alt={`${folderName} — ${currentImage.name}`}
                  decoding="async"
                  fetchPriority="high"
                  draggable={false}
                  style={{
                    imageRendering:
                      scalingFilterToCssImageRendering(scalingFilter),
                  }}
                  className={getImageClassForFit(fitMode)}
                />
              ) : (
                <img
                  key={renderedImage.id}
                  src={resolveDisplayUrl(renderedImage)}
                  alt={`${folderName} — ${renderedImage.name}`}
                  decoding="async"
                  fetchPriority="high"
                  draggable={false}
                  style={{
                    imageRendering:
                      scalingFilterToCssImageRendering(scalingFilter),
                  }}
                  className={getImageClassForFit(fitMode)}
                />
              )
            ) : null}
          </div>

          {holdLoupeActive && renderedImage && !renderedImage.isAnimatedGif && (
            <div
              ref={loupeOverlayRef}
              data-testid="hold-loupe-lens"
              aria-label="Loupe active"
              style={{
                width: "220px",
                height: "220px",
                backgroundImage: `url("${resolveDisplayUrl(renderedImage)}")`,
                backgroundRepeat: "no-repeat",
                imageRendering: scalingFilterToCssImageRendering(scalingFilter),
                willChange: "transform, background-position",
              }}
              className="pointer-events-none absolute top-0 left-0 z-30 rounded-full border-2 border-rose-400/90 bg-black shadow-2xl ring-2 ring-black/60"
            />
          )}

          {hasAnimatedGifOnScreen && readingMode === "single" && (
            <div
              role="group"
              aria-label="Contrôles GIF"
              className={`absolute bottom-16 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-zinc-700/80 bg-zinc-900/95 px-3 py-1.5 text-xs text-zinc-100 shadow-lg transition-opacity duration-200 ${barsOpacity}`}
            >
              <button
                type="button"
                aria-label={gifPlaying ? "Mettre le GIF en pause" : "Lire le GIF"}
                onClick={() => setGifPlaying((prev) => !prev)}
                className="rounded-md p-1 text-zinc-200 hover:bg-zinc-800 hover:text-white"
              >
                {gifPlaying ? (
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                aria-label="Image GIF précédente"
                onClick={() => {
                  setGifPlaying(false);
                  setGifFrameIndex((prev) =>
                    stepGifFrame(prev, Math.max(gifFrameCount, 2), -1),
                  );
                }}
                className="rounded-md p-1 text-zinc-200 hover:bg-zinc-800 hover:text-white"
              >
                <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Image GIF suivante"
                onClick={() => {
                  setGifPlaying(false);
                  setGifFrameIndex((prev) =>
                    stepGifFrame(prev, Math.max(gifFrameCount, 2), 1),
                  );
                }}
                className="rounded-md p-1 text-zinc-200 hover:bg-zinc-800 hover:text-white"
              >
                <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <select
                aria-label="Vitesse du GIF"
                value={gifSpeed}
                onChange={(e) =>
                  setGifSpeed(Number(e.target.value) as GifPlaybackSpeed)
                }
                className="rounded bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200 focus:outline-none"
              >
                {GIF_SPEED_OPTIONS.map((spd) => (
                  <option key={spd} value={spd}>
                    {spd}×
                  </option>
                ))}
              </select>
              {gifFrameCount > 0 && (
                <span className="text-[11px] text-zinc-400 tabular-nums">
                  {gifFrameIndex + 1}/{gifFrameCount}
                </span>
              )}
            </div>
          )}

          {canGoPrev && (
            <button
              type="button"
              aria-label="Page précédente"
              onClick={() => stepPage(-1)}
              className={`absolute top-1/2 left-3 z-10 -translate-y-1/2 rounded-full border border-zinc-700/70 bg-black/65 p-2.5 text-zinc-200 backdrop-blur-xs transition hover:border-zinc-500 hover:bg-black/90 hover:text-white ${barsOpacity}`}
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
          )}

          {canGoNext && (
            <button
              type="button"
              aria-label="Page suivante"
              onClick={() => stepPage(1)}
              className={`absolute top-1/2 right-3 z-10 -translate-y-1/2 rounded-full border border-zinc-700/70 bg-black/65 p-2.5 text-zinc-200 backdrop-blur-xs transition hover:border-zinc-500 hover:bg-black/90 hover:text-white ${barsOpacity}`}
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {!canGoPrev && previousChapterName && onPreviousChapter && (
        <button
          type="button"
          onClick={onPreviousChapter}
          className="absolute bottom-16 left-4 z-20 inline-flex items-center gap-1.5 rounded-xl border border-zinc-700/80 bg-zinc-900/90 px-3.5 py-2 text-xs font-medium text-zinc-100 shadow-lg backdrop-blur-xs transition hover:border-rose-500 hover:text-white"
        >
          <ChevronLeft className="h-4 w-4 text-rose-400" aria-hidden="true" />
          Chapitre précédent : {previousChapterName}
        </button>
      )}

      {!canGoNext && nextChapterName && onNextChapter && (
        <button
          type="button"
          onClick={onNextChapter}
          className={`absolute right-4 z-20 inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-lg transition hover:bg-rose-500 ${
            thumbnailStripOpen ? "bottom-44" : "bottom-16"
          }`}
        >
          Chapitre suivant : {nextChapterName}
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}

      {thumbnailStripOpen && totalPages > 0 && (() => {
        const bookmarkedIndexSet = new Set(sortedBookmarkIndices);
        return (
        <div
          data-testid="viewer-thumbnail-strip"
          aria-label="Bande de vignettes des pages"
          onWheel={(e) => {
            e.stopPropagation();
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
          className={`absolute inset-x-0 bottom-14 z-20 flex items-center gap-2 overflow-x-auto border-t border-zinc-800/80 bg-zinc-950/92 px-4 py-2.5 backdrop-blur-md transition-opacity duration-200 ${barsOpacity}`}
        >
          {images.map((img, idx) => {
            const isCurrent = idx === pageIndex;
            const isBookmarked = bookmarkedIndexSet.has(idx);
            return (
              <button
                key={img.id}
                ref={isCurrent ? activeThumbBtnRef : undefined}
                type="button"
                data-testid="thumbnail-strip-item"
                aria-label={`Aller à la page ${idx + 1}`}
                aria-current={isCurrent ? "page" : undefined}
                onClick={() => goToPage(idx)}
                className={`group relative flex h-24 w-16 shrink-0 flex-col overflow-hidden rounded-lg border transition-all ${
                  isCurrent
                    ? "border-2 border-rose-400 bg-rose-500/20 ring-2 ring-rose-400/60"
                    : "border-zinc-800 bg-zinc-900/80 opacity-75 hover:border-zinc-500 hover:opacity-100"
                }`}
              >
                <div className="relative w-full flex-1 overflow-hidden bg-zinc-950">
                  <img
                    src={getThumbnailUrl(img.id, "compact", img)}
                    alt={`Page ${idx + 1}`}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                  {isBookmarked && (
                    <Bookmark
                      aria-hidden="true"
                      className="absolute top-1 right-1 h-3 w-3 fill-amber-400 text-amber-400 drop-shadow"
                    />
                  )}
                </div>
                <span
                  className={`w-full py-0.5 text-center text-[10px] tabular-nums ${
                    isCurrent
                      ? "bg-rose-500/30 font-semibold text-white"
                      : "bg-zinc-900/90 text-zinc-400"
                  }`}
                >
                  {idx + 1}
                </span>
              </button>
            );
          })}
        </div>
        );
      })()}

      <footer
        className={`absolute inset-x-0 bottom-0 z-20 flex items-center gap-3 bg-gradient-to-t from-black/90 via-black/75 to-transparent px-4 py-3 transition-opacity duration-200 ${barsOpacity}`}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canGoPrev}
            aria-label="Première page"
            onClick={() => goToPage(0)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronsLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canGoPrev}
            aria-label="Reculer d'une page"
            onClick={() => stepPage(-1)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          ref={sliderTrackRef}
          onMouseMove={(e) => {
            if (totalPages <= 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const hoveredIdx = computeScrubberPageIndex(
              e.clientX,
              rect.left,
              rect.width,
              totalPages,
            );
            const pct = computeScrubberPreviewPercent(hoveredIdx, totalPages);
            setScrubPreview((prev) =>
              prev && prev.pageIndex === hoveredIdx && prev.percent === pct
                ? prev
                : { pageIndex: hoveredIdx, percent: pct },
            );
          }}
          onMouseLeave={() => {
            if (!isScrubbingRef.current) {
              setScrubPreview(null);
            }
          }}
          className="relative flex flex-1 items-center"
        >
          {scrubPreview && images[scrubPreview.pageIndex] && (
            <div
              data-testid="scrubber-page-preview"
              style={{ left: `${scrubPreview.percent}%` }}
              className="pointer-events-none absolute bottom-full z-30 mb-3 flex w-32 -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-zinc-700/90 bg-zinc-950/95 shadow-2xl ring-1 ring-white/10"
            >
              <div className="relative flex h-40 w-full items-center justify-center overflow-hidden bg-zinc-950">
                <img
                  src={getThumbnailUrl(
                    images[scrubPreview.pageIndex].id,
                    "grid",
                    images[scrubPreview.pageIndex],
                  )}
                  alt={`Aperçu page ${scrubPreview.pageIndex + 1}`}
                  decoding="async"
                  className="h-full w-full object-contain"
                />
                {sortedBookmarkIndices.includes(scrubPreview.pageIndex) && (
                  <Bookmark
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 h-3.5 w-3.5 fill-amber-400 text-amber-400 drop-shadow"
                  />
                )}
              </div>
              <div className="border-t border-zinc-800 px-2 py-1 text-center">
                <p className="text-[11px] font-semibold text-zinc-100 tabular-nums">
                  Page {scrubPreview.pageIndex + 1} / {totalPages}
                </p>
                <p className="truncate text-[10px] text-zinc-400">
                  {images[scrubPreview.pageIndex].name}
                </p>
              </div>
            </div>
          )}
          <input
            type="range"
            min={1}
            max={totalPages}
            value={pageIndex + 1}
            aria-label="Aller à la page"
            onPointerDown={() => {
              isScrubbingRef.current = true;
            }}
            onPointerUp={() => {
              isScrubbingRef.current = false;
              setScrubPreview(null);
            }}
            onBlur={() => {
              isScrubbingRef.current = false;
              setScrubPreview(null);
            }}
            onChange={(e) => {
              const nextIdx = Number(e.target.value) - 1;
              goToPage(nextIdx);
              if (totalPages > 0) {
                setScrubPreview({
                  pageIndex: nextIdx,
                  percent: computeScrubberPreviewPercent(nextIdx, totalPages),
                });
              }
            }}
            className="h-1.5 w-full cursor-pointer accent-rose-500"
          />
          {sortedBookmarkIndices.length > 0 && totalPages > 1 && (
            <div className="pointer-events-none absolute inset-x-0 -top-2.5 h-3">
              {sortedBookmarkIndices.map((idx) => {
                const pct = (idx / Math.max(1, totalPages - 1)) * 100;
                const bm = bookmarks.find((b) => b.pageIndex === idx);
                return (
                  <button
                    key={idx}
                    type="button"
                    data-testid="slider-bookmark-marker"
                    aria-label={`Aller au marque-page page ${idx + 1}`}
                    title={
                      bm?.note
                        ? `Page ${idx + 1} — ${bm.note}`
                        : `Marque-page : page ${idx + 1}`
                    }
                    onClick={() => goToPage(idx)}
                    style={{ left: `${pct}%` }}
                    className="pointer-events-auto absolute top-0 h-2.5 w-2.5 -translate-x-1/2 rounded-full border border-zinc-950 bg-amber-400 shadow transition-transform hover:scale-125"
                  />
                );
              })}
            </div>
          )}
        </div>

        {sortedBookmarkIndices.length > 0 && (
          <div className="flex items-center gap-0.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-1 py-0.5">
            <button
              type="button"
              disabled={prevBookmarkIndex === null}
              aria-label="Marque-page précédent"
              title="Aller au marque-page précédent"
              onClick={() => {
                if (prevBookmarkIndex !== null) goToPage(prevBookmarkIndex);
              }}
              className="rounded p-1 text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <Bookmark
              className="h-3 w-3 fill-amber-400 text-amber-400"
              aria-hidden="true"
            />
            <button
              type="button"
              disabled={nextBookmarkIndex === null}
              aria-label="Marque-page suivant"
              title="Aller au marque-page suivant"
              onClick={() => {
                if (nextBookmarkIndex !== null) goToPage(nextBookmarkIndex);
              }}
              className="rounded p-1 text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <button
          type="button"
          data-testid="toggle-thumbnail-strip"
          aria-pressed={thumbnailStripOpen}
          aria-label={
            thumbnailStripOpen
              ? "Masquer la bande de vignettes"
              : "Afficher la bande de vignettes"
          }
          title={
            thumbnailStripOpen
              ? "Masquer la bande de vignettes"
              : "Afficher la bande de vignettes"
          }
          onClick={() => setThumbnailStripOpen((open) => !open)}
          className={`rounded-lg p-1.5 transition ${
            thumbnailStripOpen
              ? "bg-rose-500/25 text-rose-300 ring-1 ring-rose-500/50"
              : "text-zinc-300 hover:bg-zinc-800 hover:text-white"
          }`}
        >
          <LayoutGrid className="h-4 w-4" aria-hidden="true" />
        </button>

        <span className="min-w-[88px] text-center text-xs font-medium text-zinc-200 tabular-nums">
          {pageCounterText}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canGoNext}
            aria-label="Avancer d'une page"
            onClick={() => stepPage(1)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canGoNext}
            aria-label="Dernière page"
            onClick={() => goToPage(totalPages - 1)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronsRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </footer>
    </div>
  );
}
