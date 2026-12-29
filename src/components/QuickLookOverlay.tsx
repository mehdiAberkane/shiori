import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  Image as ImageIcon,
  X,
} from "lucide-react";
import { formatImageFileSize } from "../lib/viewerScale";
import {
  getImageUrl,
  getThumbnailUrl,
  getViewImageUrl,
  listFolderImages,
} from "../services/backend";
import type { FolderEntry, ImageEntry } from "../types/catalog";

export type QuickLookState =
  | { kind: "image"; index: number }
  | { kind: "folder"; index: number };

interface QuickLookOverlayProps {
  state: QuickLookState;
  images: readonly ImageEntry[];
  folders: readonly FolderEntry[];
  onChangeState: (next: QuickLookState) => void;
  onClose: () => void;
  loadFolderPreviewImages?: (folderId: string) => Promise<ImageEntry[]>;
}

const MAX_FOLDER_PREVIEW_PAGES = 6;

export function QuickLookOverlay({
  state,
  images,
  folders,
  onChangeState,
  onClose,
  loadFolderPreviewImages,
}: QuickLookOverlayProps) {
  const totalCount = state.kind === "image" ? images.length : folders.length;
  const safeIndex = Math.max(0, Math.min(state.index, Math.max(0, totalCount - 1)));
  const activeImage = state.kind === "image" ? (images[safeIndex] ?? null) : null;
  const activeFolder =
    state.kind === "folder" ? (folders[safeIndex] ?? null) : null;

  const [folderPages, setFolderPages] = useState<ImageEntry[]>([]);
  const [selectedFolderPageIdx, setSelectedFolderPageIdx] = useState<number | null>(
    null,
  );

  useEffect(() => {
    setSelectedFolderPageIdx(null);
    if (!activeFolder) {
      setFolderPages([]);
      return;
    }
    let active = true;
    const loader = loadFolderPreviewImages ?? listFolderImages;
    void loader(activeFolder.id)
      .then((list) => {
        if (active) {
          setFolderPages(list.slice(0, MAX_FOLDER_PREVIEW_PAGES));
        }
      })
      .catch(() => {
        if (active) {
          setFolderPages([]);
        }
      });
    return () => {
      active = false;
    };
  }, [activeFolder, loadFolderPreviewImages]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (totalCount <= 1) return;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        const nextIdx = Math.min(totalCount - 1, safeIndex + 1);
        if (nextIdx !== safeIndex) {
          onChangeState({ kind: state.kind, index: nextIdx });
        }
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const prevIdx = Math.max(0, safeIndex - 1);
        if (prevIdx !== safeIndex) {
          onChangeState({ kind: state.kind, index: prevIdx });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onChangeState, onClose, safeIndex, state.kind, totalCount]);

  if (!activeImage && !activeFolder) {
    return null;
  }

  const canPrev = safeIndex > 0;
  const canNext = safeIndex < totalCount - 1;
  const previewedFolderPage =
    selectedFolderPageIdx !== null
      ? (folderPages[selectedFolderPageIdx] ?? null)
      : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Aperçu rapide"
      data-testid="quick-look-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 p-6 backdrop-blur-sm"
    >
      <div className="relative flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-950 shadow-2xl">
        <header className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            {activeFolder ? (
              <Folder className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
            ) : (
              <ImageIcon className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
            )}
            <span className="truncate font-semibold text-white">
              {activeImage ? activeImage.name : activeFolder?.name}
            </span>
            <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 tabular-nums">
              {safeIndex + 1} / {totalCount}
            </span>
            {activeImage && (
              <span className="hidden shrink-0 text-zinc-400 sm:inline">
                {activeImage.width && activeImage.height
                  ? `${activeImage.width} × ${activeImage.height} px · `
                  : ""}
                {formatImageFileSize(activeImage.sizeBytes)}
              </span>
            )}
            {activeFolder && (
              <span className="hidden shrink-0 text-zinc-400 sm:inline">
                {activeFolder.subfolderCount > 0
                  ? `${activeFolder.totalImageCount} pages · ${activeFolder.subfolderCount} dossiers`
                  : `${activeFolder.imageCount} pages`}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden text-[11px] text-zinc-500 md:inline">
              ← / → naviguer · Espace / Échap fermer
            </span>
            <button
              type="button"
              aria-label="Fermer l'aperçu rapide"
              onClick={onClose}
              className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="relative flex min-h-[360px] flex-1 items-center justify-center overflow-hidden bg-black p-4">
          {canPrev && (
            <button
              type="button"
              aria-label="Élément précédent"
              onClick={() =>
                onChangeState({ kind: state.kind, index: safeIndex - 1 })
              }
              className="absolute top-1/2 left-3 z-10 -translate-y-1/2 rounded-full border border-zinc-700/80 bg-zinc-900/85 p-2 text-zinc-200 transition hover:border-zinc-500 hover:text-white"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
          )}

          {activeImage ? (
            <img
              data-testid="quick-look-image"
              src={
                activeImage.isAnimatedGif
                  ? getImageUrl(activeImage.id, activeImage)
                  : getViewImageUrl(activeImage.id, 1920, activeImage)
              }
              alt={activeImage.name}
              decoding="async"
              className="max-h-[72vh] max-w-full object-contain select-none"
            />
          ) : previewedFolderPage ? (
            <img
              data-testid="quick-look-folder-main"
              src={
                previewedFolderPage.isAnimatedGif
                  ? getImageUrl(previewedFolderPage.id, previewedFolderPage)
                  : getViewImageUrl(
                      previewedFolderPage.id,
                      1920,
                      previewedFolderPage,
                    )
              }
              alt={previewedFolderPage.name}
              decoding="async"
              className="max-h-[56vh] max-w-full object-contain select-none"
            />
          ) : activeFolder?.coverImageId ? (
            <img
              data-testid="quick-look-folder-main"
              src={getThumbnailUrl(
                activeFolder.coverImageId,
                "grid",
                activeFolder.coverVersion,
              )}
              alt={`Couverture de ${activeFolder.name}`}
              decoding="async"
              className="max-h-[56vh] max-w-full object-contain select-none"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-zinc-500">
              <Folder className="h-12 w-12" aria-hidden="true" />
              <span className="text-xs">Aucun aperçu disponible</span>
            </div>
          )}

          {canNext && (
            <button
              type="button"
              aria-label="Élément suivant"
              onClick={() =>
                onChangeState({ kind: state.kind, index: safeIndex + 1 })
              }
              className="absolute top-1/2 right-3 z-10 -translate-y-1/2 rounded-full border border-zinc-700/80 bg-zinc-900/85 p-2 text-zinc-200 transition hover:border-zinc-500 hover:text-white"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
        </div>

        {activeFolder && folderPages.length > 0 && (
          <div
            data-testid="quick-look-folder-pages"
            className="flex items-center gap-2 overflow-x-auto border-t border-zinc-800 bg-zinc-950 px-4 py-2.5"
          >
            <span className="shrink-0 text-[11px] font-medium text-zinc-400">
              Premières pages :
            </span>
            {folderPages.map((page, idx) => {
              const isPicked = selectedFolderPageIdx === idx;
              return (
                <button
                  key={page.id}
                  type="button"
                  onClick={() => setSelectedFolderPageIdx(idx)}
                  className={`relative h-20 w-14 shrink-0 overflow-hidden rounded-md border transition ${
                    isPicked
                      ? "border-rose-400 ring-2 ring-rose-400/50"
                      : "border-zinc-800 opacity-80 hover:border-zinc-500 hover:opacity-100"
                  }`}
                >
                  <img
                    src={getThumbnailUrl(page.id, "compact", page)}
                    alt={page.name}
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
