import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Film,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { ImagePrefetchCache, computePrefetchOrder } from "../lib/prefetch";
import { type FitMode, resolveViewerKeyAction } from "../lib/viewerKeys";
import { getImageUrl } from "../services/backend";
import { setWindowFullscreen } from "../services/window";
import type { ImageEntry } from "../types/catalog";

interface ImageViewerProps {
  folderName: string;
  images: ImageEntry[];
  initialIndex: number;
  onClose: () => void;
}

const FIT_OPTIONS: ReadonlyArray<{ mode: FitMode; label: string; keyHint: string }> = [
  { mode: "contain", label: "Écran", keyHint: "1" },
  { mode: "width", label: "Largeur", keyHint: "2" },
  { mode: "height", label: "Hauteur", keyHint: "3" },
  { mode: "actual", label: "1:1", keyHint: "4" },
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
}: ImageViewerProps) {
  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, images.length - 1)));
  const [pageIndex, setPageIndex] = useState(safeInitial);
  const [fitMode, setFitMode] = useState<FitMode>("contain");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const cacheRef = useRef<ImagePrefetchCache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = new ImagePrefetchCache(10);
  }

  const currentImage = images[pageIndex] ?? null;
  const totalPages = images.length;

  const goToPage = useCallback(
    (nextIndex: number) => {
      if (totalPages === 0) return;
      const clamped = Math.max(0, Math.min(nextIndex, totalPages - 1));
      setPageIndex(clamped);
      if (stageRef.current) {
        stageRef.current.scrollTop = 0;
        stageRef.current.scrollLeft = 0;
      }
    },
    [totalPages],
  );

  const toggleFullscreen = useCallback(
    async (explicit?: boolean) => {
      const target = explicit ?? !isFullscreen;
      const actual = await setWindowFullscreen(target);
      setIsFullscreen(actual);
      if (!actual) {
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

  // Prefetch surrounding pages (+1, +2, -1, +3, +4, -2) into bounded LRU memory cache
  useEffect(() => {
    const cache = cacheRef.current;
    if (!cache || totalPages === 0) return;
    const indices = computePrefetchOrder(pageIndex, totalPages, 4, 2);
    const urls = indices.map((idx) => getImageUrl(images[idx].id));
    cache.warm(urls);
  }, [images, pageIndex, totalPages]);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      cache?.clear();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const action = resolveViewerKeyAction({
        key: event.key,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        targetTagName: target?.tagName,
      });
      if (!action) return;

      event.preventDefault();
      switch (action) {
        case "next":
          goToPage(pageIndex + 1);
          break;
        case "prev":
          goToPage(pageIndex - 1);
          break;
        case "first":
          goToPage(0);
          break;
        case "last":
          goToPage(totalPages - 1);
          break;
        case "toggle-fullscreen":
          void toggleFullscreen();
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
  }, [goToPage, isFullscreen, onClose, pageIndex, toggleFullscreen, totalPages]);

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (fitMode === "width" || fitMode === "actual") {
      return;
    }
    if (event.deltaY > 0) {
      goToPage(pageIndex + 1);
    } else if (event.deltaY < 0) {
      goToPage(pageIndex - 1);
    }
  };

  const currentUrl = useMemo(
    () => (currentImage ? getImageUrl(currentImage.id) : ""),
    [currentImage],
  );

  if (!currentImage) {
    return null;
  }

  const barsOpacity =
    isFullscreen && !chromeVisible
      ? "opacity-0 pointer-events-none"
      : "opacity-100";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Visionneuse — ${folderName}`}
      data-fullscreen={isFullscreen ? "true" : "false"}
      data-fit-mode={fitMode}
      onMouseMove={() => {
        if (isFullscreen && !chromeVisible) {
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
        className={`absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-3 bg-gradient-to-b from-black/90 via-black/70 to-transparent px-4 py-3 transition-opacity duration-200 ${barsOpacity}`}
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
              {currentImage.isAnimatedGif && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
                  <Film className="h-3 w-3" aria-hidden="true" />
                  GIF animé
                </span>
              )}
            </div>
            <p className="truncate text-xs text-zinc-400">{currentImage.name}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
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

      <div
        ref={stageRef}
        onWheel={handleWheel}
        onDoubleClick={() => void toggleFullscreen()}
        className={`relative flex-1 ${getStageClassForFit(fitMode)}`}
      >
        <img
          key={currentImage.id}
          src={currentUrl}
          alt={`${folderName} — ${currentImage.name}`}
          decoding="async"
          draggable={false}
          className={getImageClassForFit(fitMode)}
        />

        {pageIndex > 0 && (
          <button
            type="button"
            aria-label="Page précédente"
            onClick={() => goToPage(pageIndex - 1)}
            className={`absolute top-1/2 left-3 z-10 -translate-y-1/2 rounded-full border border-zinc-700/70 bg-black/65 p-2.5 text-zinc-200 backdrop-blur-xs transition hover:border-zinc-500 hover:bg-black/90 hover:text-white ${barsOpacity}`}
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </button>
        )}

        {pageIndex < totalPages - 1 && (
          <button
            type="button"
            aria-label="Page suivante"
            onClick={() => goToPage(pageIndex + 1)}
            className={`absolute top-1/2 right-3 z-10 -translate-y-1/2 rounded-full border border-zinc-700/70 bg-black/65 p-2.5 text-zinc-200 backdrop-blur-xs transition hover:border-zinc-500 hover:bg-black/90 hover:text-white ${barsOpacity}`}
          >
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </div>

      <footer
        className={`absolute inset-x-0 bottom-0 z-20 flex items-center gap-3 bg-gradient-to-t from-black/90 via-black/70 to-transparent px-4 py-3 transition-opacity duration-200 ${barsOpacity}`}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={pageIndex === 0}
            aria-label="Première page"
            onClick={() => goToPage(0)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronsLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={pageIndex === 0}
            aria-label="Reculer d'une page"
            onClick={() => goToPage(pageIndex - 1)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <input
          type="range"
          min={1}
          max={totalPages}
          value={pageIndex + 1}
          aria-label="Aller à la page"
          onChange={(e) => goToPage(Number(e.target.value) - 1)}
          className="h-1.5 flex-1 cursor-pointer accent-rose-500"
        />

        <span className="min-w-[76px] text-center text-xs font-medium text-zinc-200 tabular-nums">
          {pageIndex + 1} / {totalPages}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={pageIndex >= totalPages - 1}
            aria-label="Avancer d'une page"
            onClick={() => goToPage(pageIndex + 1)}
            className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={pageIndex >= totalPages - 1}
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
