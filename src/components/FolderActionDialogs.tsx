import { memo, useEffect, useRef, useState } from "react";
import {
  Archive,
  ClipboardPaste,
  Copy,
  FolderOpen,
  FolderOutput,
  ListPlus,
  Pencil,
  Scissors,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { Modal } from "./Modal";
import type { FolderEntry, ImageEntry } from "../types/catalog";

export function isArchiveFolderName(name: string): boolean {
  return /\.(cbz|zip|cb7|7z)$/i.test(name.trim());
}

export interface FolderContextMenuState {
  folder: FolderEntry;
  x: number;
  y: number;
}

interface FolderContextMenuProps {
  menu: FolderContextMenuState;
  hasClipboard: boolean;
  selectedCount?: number;
  onClose: () => void;
  onCopy: (folder: FolderEntry) => void;
  onCut: (folder: FolderEntry) => void;
  onPasteInto: (folder: FolderEntry) => void;
  onRename: (folder: FolderEntry) => void;
  onExport: (folder: FolderEntry) => void;
  onQuickCopy?: (folder: FolderEntry) => void;
  onAddToQueue?: (folder: FolderEntry) => void;
  onConvertToCbz?: (folder: FolderEntry) => void;
  onExtractArchive?: (folder: FolderEntry) => void;
  onTrash: (folder: FolderEntry) => void;
}

export const FolderContextMenu = memo(function FolderContextMenu({
  menu,
  hasClipboard,
  selectedCount = 1,
  onClose,
  onCopy,
  onCut,
  onPasteInto,
  onRename,
  onExport,
  onQuickCopy,
  onAddToQueue,
  onConvertToCbz,
  onExtractArchive,
  onTrash,
}: FolderContextMenuProps) {
  const isRoot = menu.folder.parentId === null;
  const isArchive = isArchiveFolderName(menu.folder.name);

  useEffect(() => {
    const closeOnClick = () => onClose();
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("click", closeOnClick);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("click", closeOnClick);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose]);

  return (
    <div
      role="menu"
      aria-label={`Actions pour ${menu.folder.name}`}
      style={{ top: `${menu.y}px`, left: `${menu.x}px` }}
      className="fixed z-50 w-56 rounded-xl border border-zinc-700/90 bg-zinc-900 p-1.5 text-xs text-zinc-200 shadow-2xl"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="truncate border-b border-zinc-800 px-2.5 py-1.5 font-semibold text-zinc-400">
        {menu.folder.name}
      </div>
      {!isRoot && onAddToQueue && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onAddToQueue(menu.folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-indigo-300 transition-colors hover:bg-indigo-500/15 hover:text-indigo-200"
        >
          <ListPlus className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
          {selectedCount > 1
            ? `Ajouter à la file (${selectedCount})`
            : "Ajouter à la file"}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onCopy(menu.folder);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
      >
        <Copy className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
        Copier
      </button>
      {!isRoot && onQuickCopy && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onQuickCopy(menu.folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-300 transition-colors hover:bg-rose-500/15 hover:text-rose-200"
        >
          <Zap className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
          Copie rapide
        </button>
      )}
      {!isRoot && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCut(menu.folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
        >
          <Scissors className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          Couper
        </button>
      )}
      {hasClipboard && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onPasteInto(menu.folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
        >
          <ClipboardPaste
            className="h-3.5 w-3.5 text-rose-400"
            aria-hidden="true"
          />
          Coller dans ce dossier
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onExport(menu.folder);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
      >
        <FolderOutput className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
        Copier vers un dossier externe…
      </button>
      {!isRoot && !isArchive && menu.folder.imageCount > 0 && onConvertToCbz && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onConvertToCbz(menu.folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
        >
          <Archive className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
          Compresser en CBZ…
        </button>
      )}
      {!isRoot && isArchive && onExtractArchive && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onExtractArchive(menu.folder);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
        >
          <FolderOpen className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          Extraire en dossier…
        </button>
      )}
      {!isRoot && (
        <>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onRename(menu.folder);
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800"
          >
            <Pencil className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
            Renommer
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onTrash(menu.folder);
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition-colors hover:bg-rose-500/15"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {selectedCount > 1
              ? `Mettre à la corbeille (${selectedCount} dossiers)`
              : "Mettre à la corbeille"}
          </button>
        </>
      )}
    </div>
  );
});

interface RenameFolderDialogProps {
  folder: FolderEntry;
  onCancel: () => void;
  onConfirm: (newName: string) => void;
}

export function RenameFolderDialog({
  folder,
  onCancel,
  onConfirm,
}: RenameFolderDialogProps) {
  const [name, setName] = useState(folder.name);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  return (
    <Modal
      ariaLabel={`Renommer ${folder.name}`}
      onClose={onCancel}
      initialFocusRef={inputRef}
      closeOnBackdrop={false}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) {
            onConfirm(name.trim());
          }
        }}
        className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            Renommer le dossier
          </h2>
          <button
            type="button"
            aria-label="Annuler"
            onClick={onCancel}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Nouveau nom du dossier"
          className="mt-4 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={!name.trim()}
            className="rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40"
          >
            Renommer
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface TrashConfirmDialogProps {
  folder: FolderEntry;
  extraFolders?: readonly FolderEntry[];
  onCancel: () => void;
  onConfirm: () => void;
}

export function TrashConfirmDialog({
  folder,
  extraFolders = [],
  onCancel,
  onConfirm,
}: TrashConfirmDialogProps) {
  const allFolders = [folder, ...extraFolders];
  const isBatch = allFolders.length > 1;
  const totalImages = allFolders.reduce((acc, f) => acc + f.totalImageCount, 0);

  return (
    <Modal
      ariaLabel={
        isBatch
          ? `Mettre ${allFolders.length} dossiers à la corbeille`
          : `Mettre ${folder.name} à la corbeille`
      }
      onClose={onCancel}
      closeOnBackdrop={false}
    >
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            {isBatch
              ? `Envoyer ${allFolders.length} dossiers à la corbeille ?`
              : "Envoyer à la corbeille ?"}
          </h2>
          <button
            type="button"
            aria-label="Annuler"
            onClick={onCancel}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {isBatch ? (
          <div className="mt-3 space-y-2 text-xs leading-relaxed text-zinc-300">
            <p>
              <strong className="text-white">
                {allFolders.length} dossiers
              </strong>{" "}
              contenant{" "}
              <strong className="text-rose-300">
                {totalImages}{" "}
                {totalImages > 1 ? "fichiers images" : "fichier image"}
              </strong>{" "}
              seront déplacés vers la corbeille Windows (récupérables).
            </p>
            <ul className="max-h-28 space-y-0.5 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-[11px] text-zinc-400">
              {allFolders.slice(0, 6).map((item) => (
                <li key={item.id} className="truncate">
                  • {item.name}
                </li>
              ))}
              {allFolders.length > 6 && (
                <li className="text-zinc-500">
                  … et {allFolders.length - 6} autre(s)
                </li>
              )}
            </ul>
          </div>
        ) : (
          <p className="mt-3 text-xs leading-relaxed text-zinc-300">
            Le dossier <strong className="text-white">« {folder.name} »</strong>{" "}
            contenant{" "}
            <strong className="text-rose-300">
              {folder.totalImageCount}{" "}
              {folder.totalImageCount > 1 ? "fichiers images" : "fichier image"}
            </strong>{" "}
            sera déplacé vers la corbeille Windows (récupérable).
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            Annuler
          </button>
          <button
            type="button"
            data-autofocus="true"
            onClick={onConfirm}
            className="rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
          >
            Mettre à la corbeille
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface QuickCopyConflictDialogProps {
  existingName: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function QuickCopyConflictDialog({
  existingName,
  onCancel,
  onConfirm,
}: QuickCopyConflictDialogProps) {
  return (
    <Modal
      ariaLabel={`Confirmer la copie rapide de ${existingName}`}
      onClose={onCancel}
      closeOnBackdrop={false}
    >
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            Dossier déjà présent dans la cible
          </h2>
          <button
            type="button"
            aria-label="Fermer"
            onClick={onCancel}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-zinc-300">
          <strong className="text-white">« {existingName} »</strong> existe déjà
          dans le dossier de copie rapide. Veux-tu quand même créer une copie
          supplémentaire (renommée automatiquement) ?
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            Annuler
          </button>
          <button
            type="button"
            data-autofocus="true"
            onClick={onConfirm}
            className="rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
          >
            Copier quand même
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface TrashImagesConfirmDialogProps {
  images: readonly ImageEntry[];
  onCancel: () => void;
  onConfirm: () => void;
}

export function TrashImagesConfirmDialog({
  images,
  onCancel,
  onConfirm,
}: TrashImagesConfirmDialogProps) {
  if (images.length === 0) return null;
  const isBatch = images.length > 1;
  const first = images[0];

  return (
    <Modal
      ariaLabel={
        isBatch
          ? `Mettre ${images.length} images à la corbeille`
          : `Mettre ${first.name} à la corbeille`
      }
      onClose={onCancel}
      closeOnBackdrop={false}
    >
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            {isBatch
              ? `Envoyer ${images.length} images à la corbeille ?`
              : "Envoyer l'image à la corbeille ?"}
          </h2>
          <button
            type="button"
            aria-label="Fermer"
            onClick={onCancel}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {isBatch ? (
          <div className="mt-3 space-y-2 text-xs leading-relaxed text-zinc-300">
            <p>
              <strong className="text-white">{images.length} images</strong>{" "}
              seront déplacées vers la corbeille Windows (récupérables).
            </p>
            <ul className="max-h-28 space-y-0.5 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-[11px] text-zinc-400">
              {images.slice(0, 6).map((item) => (
                <li key={item.id} className="truncate">
                  • {item.name}
                </li>
              ))}
              {images.length > 6 && (
                <li className="text-zinc-500">
                  … et {images.length - 6} autre(s)
                </li>
              )}
            </ul>
          </div>
        ) : (
          <p className="mt-3 text-xs leading-relaxed text-zinc-300">
            L&apos;image <strong className="text-white">« {first.name} »</strong>{" "}
            sera déplacée vers la corbeille Windows (récupérable).
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            Annuler
          </button>
          <button
            type="button"
            data-autofocus="true"
            onClick={onConfirm}
            className="rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
          >
            Mettre à la corbeille
          </button>
        </div>
      </div>
    </Modal>
  );
}
