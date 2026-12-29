import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Folder,
  Image as ImageIcon,
  Star,
} from "lucide-react";
import {
  HOVER_SCRUB_DWELL_MS,
  HOVER_SCRUB_FRACTIONS,
  type MosaicCoverItem,
  computeHoverScrubSlot,
  getCachedFolderScrubSamples,
  pickHoverScrubSamples,
  setCachedFolderScrubSamples,
} from "../lib/folderPreview";
import { getFolderViewMetrics } from "../lib/folderViewModes";
import {
  computeProgressPercent,
  getFolderReadingStatus,
} from "../lib/readingProgress";
import { formatMissingChaptersList } from "../lib/series";
import {
  DEFAULT_THUMB_SCALE,
  scaleCardMetrics,
  selectThumbnailTierForCard,
  stepThumbnailScaleFromWheel,
} from "../lib/thumbnailScale";
import {
  type ThumbnailSize,
  getThumbnailUrl,
  listFolderImages,
} from "../services/backend";
import type {
  FolderEntry,
  FolderViewMode,
  GridDensity,
  ImageEntry,
  ReadingProgress,
} from "../types/catalog";
import { VirtualizedGrid } from "./VirtualizedGrid";

interface VirtualizedFolderGridProps {
  folders: FolderEntry[];
  selectedFolderId: string | null;
  selectedFolderIds?: ReadonlySet<string>;
  showRelativePath: boolean;
  progressByFolder?: Record<string, ReadingProgress>;
  favoriteIds?: ReadonlySet<string>;
  newFolderIds?: ReadonlySet<string>;
  missingChaptersByFolder?: ReadonlyMap<string, number[]>;
  mosaicCoversByFolder?: ReadonlyMap<string, readonly MosaicCoverItem[]>;
  loadFolderPreviewImages?: (folderId: string) => Promise<ImageEntry[]>;
  gridDensity?: GridDensity;
  viewMode?: FolderViewMode;
  thumbnailScale?: number;
  onThumbnailScaleChange?: (scale: number) => void;
  scrollKey?: string | null;
  initialScrollTop?: number;
  scrollToIndexRequest?: { index: number; token: number } | null;
  onScrollTopChange?: (scrollTop: number) => void;
  onSelectFolder?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
  onClearSelection?: () => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onToggleFavorite?: (folder: FolderEntry) => void;
  onFolderContextMenu?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

interface FolderCardProps {
  folder: FolderEntry;
  active: boolean;
  selected: boolean;
  favorite: boolean;
  isNew: boolean;
  missingChapters?: readonly number[];
  mosaicCovers?: readonly MosaicCoverItem[];
  loadFolderPreviewImages?: (folderId: string) => Promise<ImageEntry[]>;
  showRelativePath: boolean;
  progress: ReadingProgress | undefined;
  cardHeight: number;
  thumbTier: ThumbnailSize;
  viewMode: FolderViewMode;
  onSelectFolder?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onToggleFavorite?: (folder: FolderEntry) => void;
  onContextMenu?: (
    folder: FolderEntry,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

const FolderCard = memo(function FolderCard({
  folder,
  active,
  selected,
  favorite,
  isNew,
  missingChapters,
  mosaicCovers,
  loadFolderPreviewImages,
  showRelativePath,
  progress,
  cardHeight,
  thumbTier,
  viewMode,
  onSelectFolder,
  onOpenFolder,
  onToggleFavorite,
  onContextMenu,
}: FolderCardProps) {
  const isHighlighted = selected || active;
  const handleCardClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (onSelectFolder) {
      onSelectFolder(folder, e);
    } else {
      onOpenFolder(folder);
    }
  };
  const handleCardDoubleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onOpenFolder(folder);
  };
  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onOpenFolder(folder);
    }
  };
  const isContainer = folder.subfolderCount > 0;
  const hasMosaic = Boolean(
    isContainer && mosaicCovers && mosaicCovers.length >= 2,
  );
  const canHoverScrub = !hasMosaic && folder.imageCount >= 2;
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const [scrubSamples, setScrubSamples] = useState<ImageEntry[] | null>(
    () => getCachedFolderScrubSamples(folder.id) ?? null,
  );
  const dwellTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (dwellTimerRef.current !== null) {
        window.clearTimeout(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
    };
  }, []);

  const handleCoverMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canHoverScrub) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const slot = computeHoverScrubSlot(e.clientX, rect.left, rect.width);
      setHoverSlot(slot);

      const cached = getCachedFolderScrubSamples(folder.id);
      if (cached) {
        if (scrubSamples !== cached) {
          setScrubSamples(cached);
        }
        return;
      }

      // Wait until the pointer pauses briefly before requesting folder images (SHI-158)
      if (dwellTimerRef.current !== null) {
        window.clearTimeout(dwellTimerRef.current);
      }
      dwellTimerRef.current = window.setTimeout(() => {
        dwellTimerRef.current = null;
        const loader = loadFolderPreviewImages ?? listFolderImages;
        void loader(folder.id)
          .then((imgs) => {
            const picked = pickHoverScrubSamples(imgs);
            setCachedFolderScrubSamples(folder.id, picked);
            if (mountedRef.current) {
              setScrubSamples(picked);
            }
          })
          .catch(() => {
            // Non-blocking preview fallback
          });
      }, HOVER_SCRUB_DWELL_MS);
    },
    [canHoverScrub, folder.id, loadFolderPreviewImages, scrubSamples],
  );

  const handleCoverMouseLeave = useCallback(() => {
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    setHoverSlot(null);
  }, []);

  const activeScrubImage =
    hoverSlot !== null && scrubSamples && scrubSamples.length > 0
      ? (scrubSamples[Math.min(hoverSlot, scrubSamples.length - 1)] ?? null)
      : null;

  const countValue = isContainer ? folder.totalImageCount : folder.imageCount;
  const status =
    folder.imageCount > 0
      ? getFolderReadingStatus(progress, folder.imageCount)
      : null;
  const progressPct =
    status === "in_progress"
      ? computeProgressPercent(progress, folder.imageCount)
      : 0;

  if (viewMode === "list") {
    return (
      <div
        style={{
          height: `${cardHeight}px`,
          contain: "layout style paint",
        }}
        className={`group flex items-center gap-2 rounded-lg border px-3 transition-all ${
          isHighlighted
            ? "border-2 border-rose-400 bg-rose-500/25 ring-2 ring-rose-400/60 shadow-[0_0_16px_rgba(244,63,94,0.3)]"
            : "border-zinc-800/70 bg-zinc-900/40 hover:border-zinc-700"
        }`}
      >
        <button
          type="button"
          aria-selected={selected}
          data-selected={selected ? "true" : "false"}
          onClick={handleCardClick}
          onDoubleClick={handleCardDoubleClick}
          onKeyDown={handleCardKeyDown}
          onContextMenu={
            onContextMenu
              ? (e) => {
                  e.preventDefault();
                  onContextMenu(folder, e);
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          {isHighlighted && (
            <span
              aria-hidden="true"
              className="h-5 w-1 shrink-0 rounded-full bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.9)]"
            />
          )}
          <Folder
            className={`h-4 w-4 shrink-0 ${
              isHighlighted ? "text-rose-300" : "text-rose-400"
            }`}
            aria-hidden="true"
          />
          <span
            className={`min-w-0 flex-1 truncate text-sm ${
              isHighlighted
                ? "font-semibold text-white"
                : "font-medium text-zinc-100"
            }`}
          >
            {folder.name}
            {showRelativePath && folder.relativePath !== folder.name && (
              <span className="ml-2 text-xs font-normal text-zinc-500">
                {folder.relativePath}
              </span>
            )}
          </span>
          {status === "read" && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              Lu
            </span>
          )}
          {status === "in_progress" && progress && (
            <span className="shrink-0 rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              {Math.min(progress.lastPageIndex + 1, folder.imageCount)}/
              {folder.imageCount}
            </span>
          )}
          <span className="w-24 shrink-0 text-right text-xs text-zinc-400 tabular-nums">
            {folder.subfolderCount > 0
              ? `${folder.subfolderCount} ${folder.subfolderCount > 1 ? "dossiers" : "dossier"}`
              : "—"}
          </span>
          <span className="w-20 shrink-0 text-right text-xs text-zinc-400 tabular-nums">
            {countValue} {countValue > 1 ? "pages" : "page"}
          </span>
        </button>
        {onToggleFavorite && (
          <button
            type="button"
            aria-pressed={favorite}
            aria-label={
              favorite
                ? `Retirer ${folder.name} des favoris`
                : `Ajouter ${folder.name} aux favoris`
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(folder);
            }}
            className={`rounded-md p-1 transition-colors ${
              favorite
                ? "text-amber-400 hover:bg-amber-500/20"
                : "text-zinc-500 hover:text-amber-300"
            }`}
          >
            <Star
              className="h-3.5 w-3.5"
              fill={favorite ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
    );
  }

  if (viewMode === "compact-folders") {
    return (
      <div
        style={{
          height: `${cardHeight}px`,
          contain: "layout style paint",
        }}
        className={`group flex items-center gap-2 rounded-xl border px-3 transition-all ${
          isHighlighted
            ? "border-2 border-rose-400 bg-rose-500/25 ring-2 ring-rose-400/60 shadow-[0_0_18px_rgba(244,63,94,0.35)]"
            : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
        }`}
      >
        <button
          type="button"
          aria-selected={selected}
          data-selected={selected ? "true" : "false"}
          onClick={handleCardClick}
          onDoubleClick={handleCardDoubleClick}
          onKeyDown={handleCardKeyDown}
          onContextMenu={
            onContextMenu
              ? (e) => {
                  e.preventDefault();
                  onContextMenu(folder, e);
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          {isHighlighted && (
            <span
              aria-hidden="true"
              className="h-6 w-1 shrink-0 rounded-full bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.9)]"
            />
          )}
          <Folder
            className={`h-5 w-5 shrink-0 ${
              isHighlighted ? "text-rose-300" : "text-rose-400"
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <p
              className={`truncate text-xs ${
                isHighlighted
                  ? "font-semibold text-white"
                  : "font-medium text-zinc-100"
              }`}
            >
              {folder.name}
            </p>
            <p
              className={`truncate text-[11px] ${
                isHighlighted ? "text-rose-200/90" : "text-zinc-400"
              }`}
            >
              {countValue} {countValue > 1 ? "pages" : "page"}
              {isContainer ? ` · ${folder.subfolderCount} doss.` : ""}
            </p>
          </div>
        </button>
        {onToggleFavorite && (
          <button
            type="button"
            aria-pressed={favorite}
            aria-label={
              favorite
                ? `Retirer ${folder.name} des favoris`
                : `Ajouter ${folder.name} aux favoris`
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(folder);
            }}
            className={`rounded-md p-1 transition-colors ${
              favorite
                ? "text-amber-400 hover:bg-amber-500/20"
                : "text-zinc-500 hover:text-amber-300"
            }`}
          >
            <Star
              className="h-3.5 w-3.5"
              fill={favorite ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        height: `${cardHeight}px`,
        contain: "layout style paint",
      }}
      className={`group relative flex flex-col overflow-hidden rounded-xl border transition-all ${
        isHighlighted
          ? "border-2 border-rose-400 bg-rose-500/25 ring-2 ring-rose-400/70 ring-offset-2 ring-offset-zinc-950 shadow-[0_0_24px_rgba(244,63,94,0.45)]"
          : "border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700"
      }`}
    >
      <button
        type="button"
        aria-selected={selected}
        data-selected={selected ? "true" : "false"}
        onClick={handleCardClick}
        onDoubleClick={handleCardDoubleClick}
        onKeyDown={handleCardKeyDown}
        onContextMenu={
          onContextMenu
            ? (e) => {
                e.preventDefault();
                onContextMenu(folder, e);
              }
            : undefined
        }
        className="flex h-full w-full flex-col text-left"
      >
        <div
          onMouseMove={canHoverScrub ? handleCoverMouseMove : undefined}
          onMouseLeave={canHoverScrub ? handleCoverMouseLeave : undefined}
          className={`relative w-full flex-1 overflow-hidden bg-zinc-950 ${
            isHighlighted ? "ring-2 ring-inset ring-rose-400/40" : ""
          }`}
        >
        {hasMosaic && mosaicCovers ? (
          <div
            data-testid="folder-mosaic-cover"
            className="grid h-full w-full grid-cols-2 grid-rows-2 gap-0.5 bg-zinc-950"
          >
            {[0, 1, 2, 3].map((slotIdx) => {
              const item = mosaicCovers[slotIdx];
              if (!item) {
                return (
                  <div
                    key={slotIdx}
                    className="h-full w-full bg-zinc-900/70"
                    aria-hidden="true"
                  />
                );
              }
              return (
                <img
                  key={item.imageId}
                  src={getThumbnailUrl(item.imageId, "compact", item.version)}
                  alt={slotIdx === 0 ? `Couverture de ${folder.name}` : ""}
                  decoding="async"
                  className="h-full w-full object-cover"
                />
              );
            })}
          </div>
        ) : activeScrubImage ? (
          <img
            data-testid="folder-hover-scrub-image"
            src={getThumbnailUrl(activeScrubImage.id, "grid", activeScrubImage)}
            alt={`Aperçu de ${folder.name} (${activeScrubImage.name})`}
            decoding="async"
            className="h-full w-full object-cover"
          />
        ) : folder.coverImageId ? (
          <img
            src={getThumbnailUrl(folder.coverImageId, thumbTier, folder.coverVersion)}
            alt={`Couverture de ${folder.name}`}
            decoding="async"
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-zinc-700">
            <ImageIcon className="h-8 w-8" aria-hidden="true" />
          </div>
        )}

        {hoverSlot !== null && canHoverScrub && (
          <div
            data-testid="folder-hover-scrub-indicator"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2 top-1.5 z-10 grid grid-cols-4 gap-1"
          >
            {HOVER_SCRUB_FRACTIONS.map((frac, idx) => (
              <span
                key={frac}
                data-active={idx === hoverSlot ? "true" : "false"}
                className={`h-1 rounded-full transition-colors ${
                  idx === hoverSlot
                    ? "bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.9)]"
                    : "bg-white/35"
                }`}
              />
            ))}
          </div>
        )}

        {isHighlighted && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-rose-500/10"
          />
        )}

        {status === "read" && (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-md bg-emerald-600/95 px-2 py-0.5 text-[10px] font-semibold text-white">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            Lu
          </span>
        )}

        {status === "in_progress" && progress && (
          <span className="absolute top-2 left-2 rounded-md bg-rose-600/95 px-2 py-0.5 text-[10px] font-semibold text-white">
            En cours · {Math.min(progress.lastPageIndex + 1, folder.imageCount)}/
            {folder.imageCount}
          </span>
        )}

        {isNew && (
          <span
            data-testid="folder-new-badge"
            className="absolute bottom-2 left-2 rounded-md bg-emerald-500/95 px-2 py-0.5 text-[10px] font-semibold text-zinc-950 shadow"
          >
            Nouveau
          </span>
        )}

        {folder.missingPages && folder.missingPages.length > 0 && (
          <span
            data-testid="folder-missing-pages-badge"
            title={`Pages manquantes : ${formatMissingChaptersList(folder.missingPages)}`}
            className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-amber-500/95 px-2 py-0.5 text-[10px] font-semibold text-zinc-950 shadow"
          >
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {folder.missingPages.length}{" "}
            {folder.missingPages.length > 1
              ? "pages manquantes"
              : "page manquante"}
          </span>
        )}

        {(!folder.missingPages || folder.missingPages.length === 0) &&
          missingChapters &&
          missingChapters.length > 0 && (
            <span
              data-testid="folder-missing-chapters-badge"
              title={`Chapitres manquants : ${formatMissingChaptersList(missingChapters)}`}
              className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-amber-500/95 px-2 py-0.5 text-[10px] font-semibold text-zinc-950 shadow"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {missingChapters.length}{" "}
              {missingChapters.length > 1 ? "manquants" : "manquant"}
            </span>
          )}

        {isContainer && (
          <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-zinc-950/90 px-2 py-0.5 text-[11px] font-medium text-zinc-200">
            <Folder className="h-3 w-3 text-rose-400" aria-hidden="true" />
            {folder.subfolderCount}
          </span>
        )}

        {status === "in_progress" && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-zinc-950/80">
            <div
              className="h-full bg-rose-500"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      <div
        className={`shrink-0 p-3 transition-colors ${
          isHighlighted ? "border-t border-rose-400/40 bg-rose-500/25" : ""
        }`}
      >
        <div className="flex items-center gap-1.5">
          {isHighlighted && (
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.9)]"
            />
          )}
          <p
            className={`truncate text-sm ${
              isHighlighted
                ? "font-semibold text-white"
                : "font-medium text-zinc-100"
            }`}
          >
            {folder.name}
          </p>
        </div>
        {showRelativePath && folder.relativePath !== folder.name && (
          <p
            className={`truncate text-[11px] ${
              isHighlighted ? "text-rose-200/80" : "text-zinc-500"
            }`}
          >
            {folder.relativePath}
          </p>
        )}
        <p
          className={`mt-1 text-xs ${
            isHighlighted ? "text-rose-100/90" : "text-zinc-400"
          }`}
        >
          {countValue} {countValue > 1 ? "pages" : "page"}
          {isContainer
            ? ` · ${folder.subfolderCount} ${folder.subfolderCount > 1 ? "dossiers" : "dossier"}`
            : ""}
        </p>
      </div>
      </button>
      {onToggleFavorite && (
        <button
          type="button"
          aria-pressed={favorite}
          aria-label={
            favorite
              ? `Retirer ${folder.name} des favoris`
              : `Ajouter ${folder.name} aux favoris`
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(folder);
          }}
          className={`absolute right-2 bottom-[68px] rounded-lg p-1.5 transition-colors ${
            favorite
              ? "bg-amber-500/20 text-amber-400 hover:bg-amber-500/30"
              : "bg-zinc-950/75 text-zinc-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-amber-300"
          }`}
        >
          <Star
            className="h-3.5 w-3.5"
            fill={favorite ? "currentColor" : "none"}
            aria-hidden="true"
          />
        </button>
      )}
    </div>
  );
});

export const VirtualizedFolderGrid = memo(function VirtualizedFolderGrid({
  folders,
  selectedFolderId,
  selectedFolderIds,
  showRelativePath,
  progressByFolder,
  favoriteIds,
  newFolderIds,
  missingChaptersByFolder,
  mosaicCoversByFolder,
  loadFolderPreviewImages,
  gridDensity = "normal",
  viewMode = "grid-md",
  thumbnailScale = DEFAULT_THUMB_SCALE,
  onThumbnailScaleChange,
  scrollKey = null,
  initialScrollTop = 0,
  scrollToIndexRequest = null,
  onScrollTopChange,
  onSelectFolder,
  onClearSelection,
  onOpenFolder,
  onToggleFavorite,
  onFolderContextMenu,
}: VirtualizedFolderGridProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const scaleRef = useRef(thumbnailScale);
  scaleRef.current = thumbnailScale;

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || !onThumbnailScaleChange || viewMode === "list" || viewMode === "compact-folders") {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      onThumbnailScaleChange(
        stepThumbnailScaleFromWheel(scaleRef.current, event.deltaY),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onThumbnailScaleChange, viewMode]);

  const baseMetrics = getFolderViewMetrics(viewMode, gridDensity);
  const metrics =
    viewMode === "list" || viewMode === "compact-folders"
      ? baseMetrics
      : scaleCardMetrics(baseMetrics, thumbnailScale);
  const dpr =
    typeof window !== "undefined" && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  const thumbTier = selectThumbnailTierForCard(metrics.minCardWidth, dpr);

  const renderItem = useCallback(
    (folder: FolderEntry, _index: number, cardHeight: number) => (
      <FolderCard
        key={folder.id}
        folder={folder}
        active={folder.id === selectedFolderId}
        selected={selectedFolderIds?.has(folder.id) ?? false}
        favorite={favoriteIds?.has(folder.id) ?? false}
        isNew={newFolderIds?.has(folder.id) ?? false}
        missingChapters={missingChaptersByFolder?.get(folder.id)}
        mosaicCovers={mosaicCoversByFolder?.get(folder.id)}
        loadFolderPreviewImages={loadFolderPreviewImages}
        showRelativePath={showRelativePath}
        progress={progressByFolder?.[folder.id]}
        cardHeight={cardHeight}
        thumbTier={thumbTier}
        viewMode={viewMode}
        onSelectFolder={onSelectFolder}
        onOpenFolder={onOpenFolder}
        onToggleFavorite={onToggleFavorite}
        onContextMenu={onFolderContextMenu}
      />
    ),
    [
      favoriteIds,
      loadFolderPreviewImages,
      missingChaptersByFolder,
      mosaicCoversByFolder,
      newFolderIds,
      onFolderContextMenu,
      onOpenFolder,
      onSelectFolder,
      onToggleFavorite,
      progressByFolder,
      selectedFolderId,
      selectedFolderIds,
      showRelativePath,
      thumbTier,
      viewMode,
    ],
  );

  return (
    <div
      ref={wrapperRef}
      data-thumb-scale={thumbnailScale}
      className="h-full w-full"
      onClick={() => {
        onClearSelection?.();
      }}
    >
      <VirtualizedGrid
        items={folders}
        minCardWidth={metrics.minCardWidth}
        rowHeight={metrics.rowHeight}
        gap={metrics.gap}
        defaultColumns={metrics.defaultColumns}
        testId="virtualized-folder-grid"
        scrollKey={scrollKey}
        initialScrollTop={initialScrollTop}
        scrollToIndexRequest={scrollToIndexRequest}
        onScrollTopChange={onScrollTopChange}
        renderItem={renderItem}
      />
    </div>
  );
});
