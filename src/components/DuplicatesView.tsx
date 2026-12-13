import { useState } from "react";
import {
  Archive,
  Copy,
  Folder,
  FolderOpen,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { DuplicateGroup, DuplicateItem } from "../types/catalog";

interface DuplicatesViewProps {
  groups: readonly DuplicateGroup[];
  scanning: boolean;
  scopeAllLibraries: boolean;
  onToggleScope: (allLibraries: boolean) => void;
  onRescan: () => void;
  onOpenItem: (item: DuplicateItem) => void;
  onConfirmTrashItem: (item: DuplicateItem) => void;
  onClose?: () => void;
}

export function formatDuplicateBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} Go`;
}

export function DuplicatesView({
  groups,
  scanning,
  scopeAllLibraries,
  onToggleScope,
  onRescan,
  onOpenItem,
  onConfirmTrashItem,
  onClose,
}: DuplicatesViewProps) {
  const [pendingTrashId, setPendingTrashId] = useState<string | null>(null);

  const totalRedundantBytes = groups.reduce((acc, group) => {
    const sorted = [...group.items].sort((a, b) => a.totalBytes - b.totalBytes);
    return (
      acc +
      sorted.slice(0, Math.max(0, sorted.length - 1)).reduce((s, i) => s + i.totalBytes, 0)
    );
  }, 0);

  return (
    <section
      aria-label="Détection des doublons"
      className="flex h-full flex-col overflow-y-auto px-6 py-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-4">
        <div className="flex items-center gap-2.5">
          <Copy className="h-5 w-5 text-amber-400" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-white">
              Doublons détectés
            </h2>
            <p className="text-xs text-zinc-400">
              {scanning
                ? "Comparaison des empreintes de contenu en arrière-plan…"
                : groups.length > 0
                  ? `${groups.length} groupe(s) de doublons · ~${formatDuplicateBytes(totalRedundantBytes)} récupérables`
                  : "Aucun doublon détecté sur la portée sélectionnée."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
            <button
              type="button"
              aria-pressed={!scopeAllLibraries}
              onClick={() => onToggleScope(false)}
              className={`rounded-md px-2.5 py-1 transition-colors ${
                !scopeAllLibraries
                  ? "bg-zinc-800 font-medium text-white"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              Bibliothèque active
            </button>
            <button
              type="button"
              aria-pressed={scopeAllLibraries}
              onClick={() => onToggleScope(true)}
              className={`rounded-md px-2.5 py-1 transition-colors ${
                scopeAllLibraries
                  ? "bg-zinc-800 font-medium text-white"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              Toutes les bibliothèques
            </button>
          </div>

          <button
            type="button"
            disabled={scanning}
            onClick={onRescan}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 transition-colors hover:border-amber-500/60 hover:text-white disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${scanning ? "animate-spin text-amber-400" : ""}`}
              aria-hidden="true"
            />
            Analyser
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer les doublons"
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Retour
            </button>
          )}
        </div>
      </div>

      {scanning ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-xs text-zinc-400">
          <RefreshCw className="h-6 w-6 animate-spin text-amber-400" aria-hidden="true" />
          <p>Analyse du contenu des dossiers et archives en cours…</p>
        </div>
      ) : groups.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
          <Copy className="mb-3 h-9 w-9 text-zinc-700" aria-hidden="true" />
          <p className="text-sm font-medium text-zinc-300">
            Aucun doublon identifié
          </p>
          <p className="mt-1 max-w-md text-xs text-zinc-500">
            Deux dossiers ou archives contenant exactement les mêmes pages
            (même sous des noms différents) apparaîtront ici côte à côte.
          </p>
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          {groups.map((group) => (
            <div
              key={group.contentHash}
              className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">
                  {group.items.length} copies identiques · {group.imageCount}{" "}
                  {group.imageCount > 1 ? "pages" : "page"}
                </span>
                <span className="font-mono text-[11px] text-zinc-500">
                  SHA-256 : {group.contentHash.slice(0, 12)}…
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {group.items.map((item) => {
                  const isConfirming = pendingTrashId === item.folderId;
                  return (
                    <div
                      key={item.folderId}
                      className="flex gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3"
                    >
                      <div className="h-24 w-16 shrink-0 overflow-hidden rounded-md bg-zinc-900">
                        {item.coverImageId ? (
                          <img
                            src={getThumbnailUrl(item.coverImageId)}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            {item.isArchive ? (
                              <Archive className="h-5 w-5" aria-hidden="true" />
                            ) : (
                              <Folder className="h-5 w-5" aria-hidden="true" />
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col justify-between">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                item.isArchive
                                  ? "bg-indigo-500/20 text-indigo-300"
                                  : "bg-zinc-800 text-zinc-300"
                              }`}
                            >
                              {item.isArchive ? "Archive" : "Dossier"}
                            </span>
                            <p className="truncate text-sm font-medium text-white">
                              {item.name}
                            </p>
                          </div>
                          <p className="mt-1 truncate text-xs text-zinc-400">
                            {item.libraryName} · {item.relativePath}
                          </p>
                          <p className="mt-0.5 text-xs font-medium text-amber-300 tabular-nums">
                            {formatDuplicateBytes(item.totalBytes)} ·{" "}
                            {item.imageCount} p.
                          </p>
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenItem(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 transition-colors hover:border-zinc-500 hover:text-white"
                          >
                            <FolderOpen className="h-3 w-3" aria-hidden="true" />
                            Ouvrir
                          </button>

                          {!isConfirming ? (
                            <button
                              type="button"
                              onClick={() => setPendingTrashId(item.folderId)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-300 transition-colors hover:bg-rose-500/20"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              Corbeille
                            </button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingTrashId(null);
                                  onConfirmTrashItem(item);
                                }}
                                className="rounded-md bg-rose-600 px-2 py-1 text-xs font-medium text-white hover:bg-rose-500"
                              >
                                Confirmer
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingTrashId(null)}
                                className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:text-white"
                              >
                                Annuler
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
