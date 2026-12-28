import { memo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  GripVertical,
  ListVideo,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { FolderEntry } from "../types/catalog";
import { Modal } from "./Modal";

export interface QueuedFolderItem {
  folderId: string;
  folder: FolderEntry | null;
}

interface ReadingQueueModalProps {
  items: readonly QueuedFolderItem[];
  onClose: () => void;
  onStartQueue: () => void;
  onPlayItem: (folder: FolderEntry) => void;
  onMoveItem: (index: number, delta: -1 | 1) => void;
  onReorderItem: (fromIndex: number, toIndex: number) => void;
  onRemoveItem: (folderId: string) => void;
  onClearQueue: () => void;
}

export const ReadingQueueModal = memo(function ReadingQueueModal({
  items,
  onClose,
  onStartQueue,
  onPlayItem,
  onMoveItem,
  onReorderItem,
  onRemoveItem,
  onClearQueue,
}: ReadingQueueModalProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const playableCount = items.filter((item) => item.folder !== null).length;

  return (
    <Modal
      onClose={onClose}
      ariaLabel="File À lire ensuite"
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
      <header className="flex items-center justify-between gap-3 border-b border-zinc-800 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <ListVideo className="h-5 w-5 text-rose-400" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              File « À lire ensuite » ({items.length})
            </h2>
            <p className="text-xs text-zinc-400">
              Lisez vos dossiers d&apos;affilée dans l&apos;ordre choisi. Chaque
              chapitre est retiré automatiquement une fois lu.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer la file À lire ensuite"
          className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/40 px-5 py-2.5">
        <button
          type="button"
          disabled={playableCount === 0}
          onClick={onStartQueue}
          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          Lancer la file
        </button>

        {items.length > 0 && (
          <button
            type="button"
            onClick={onClearQueue}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-400 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Vider la file
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 py-14 text-center">
            <ListVideo
              className="mb-3 h-9 w-9 text-zinc-600"
              aria-hidden="true"
            />
            <p className="text-sm font-medium text-zinc-300">
              Votre file est vide
            </p>
            <p className="mt-1 max-w-sm text-xs text-zinc-500">
              Faites un clic droit sur un dossier ou chapitre et choisissez «
              Ajouter à la file » pour préparer votre séance de lecture.
            </p>
          </div>
        ) : (
          <ol className="space-y-2" data-testid="reading-queue-list">
            {items.map((item, idx) => {
              const folder = item.folder;
              return (
                <li
                  key={item.folderId}
                  data-testid="reading-queue-item"
                  draggable
                  onDragStart={() => setDragIndex(idx)}
                  onDragOver={(e) => {
                    e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragIndex !== null && dragIndex !== idx) {
                      onReorderItem(dragIndex, idx);
                    }
                    setDragIndex(null);
                  }}
                  onDragEnd={() => setDragIndex(null)}
                  className={`flex items-center gap-3 rounded-xl border px-3 py-2 transition-colors ${
                    dragIndex === idx
                      ? "border-rose-500/60 bg-rose-500/10 opacity-70"
                      : "border-zinc-800/80 bg-zinc-900/60 hover:border-zinc-700"
                  }`}
                >
                  <GripVertical
                    className="h-4 w-4 shrink-0 cursor-grab text-zinc-600"
                    aria-hidden="true"
                  />
                  <span className="w-5 shrink-0 text-center text-xs font-semibold text-zinc-500 tabular-nums">
                    {idx + 1}
                  </span>

                  <div className="h-12 w-9 shrink-0 overflow-hidden rounded-md bg-zinc-950">
                    {folder?.coverImageId ? (
                      <img
                        src={getThumbnailUrl(folder.coverImageId)}
                        alt={folder.name}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-zinc-700">
                        <BookOpen className="h-4 w-4" aria-hidden="true" />
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!folder}
                    onClick={() => folder && onPlayItem(folder)}
                    className="min-w-0 flex-1 text-left disabled:opacity-50"
                  >
                    <p className="truncate text-sm font-medium text-zinc-100 hover:text-rose-300">
                      {folder ? folder.name : `Dossier introuvable (${item.folderId})`}
                    </p>
                    {folder && (
                      <p className="truncate text-[11px] text-zinc-400">
                        {folder.relativePath || folder.name} ·{" "}
                        {folder.imageCount}{" "}
                        {folder.imageCount > 1 ? "pages" : "page"}
                      </p>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      aria-label={`Monter ${folder?.name ?? item.folderId}`}
                      onClick={() => onMoveItem(idx, -1)}
                      className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === items.length - 1}
                      aria-label={`Descendre ${folder?.name ?? item.folderId}`}
                      onClick={() => onMoveItem(idx, 1)}
                      className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Retirer ${folder?.name ?? item.folderId} de la file`}
                      onClick={() => onRemoveItem(item.folderId)}
                      className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-red-500/15 hover:text-red-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      </div>
    </Modal>
  );
});
