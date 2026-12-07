import { memo } from "react";
import {
  Bookmark,
  Download,
  FolderPlus,
  HardDrive,
  Home,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import type { FolderIndex } from "../lib/explorer";
import type { AppInfo, FolderEntry, LibrarySummary } from "../types/catalog";
import { FolderTree } from "./FolderTree";

interface LibrarySidebarProps {
  info: AppInfo | null;
  libraries: LibrarySummary[];
  selectedLibraryId: string | null;
  busy: boolean;
  folderIndex: FolderIndex;
  currentFolderId: string | null;
  expandedIds: Set<string>;
  onAddLibrary: () => void;
  onSelectLibrary: (libraryId: string) => void;
  onRescanLibrary: (libraryId: string) => void;
  onRemoveLibrary: (libraryId: string) => void;
  onToggleExpand: (folderId: string) => void;
  onSelectFolder: (folder: FolderEntry) => void;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void;
  onOpenSettings?: () => void;
  bookmarkCount?: number;
  onOpenBookmarks?: () => void;
  homeOpen?: boolean;
  onToggleHome?: () => void;
  newCountsByLibrary?: Readonly<Record<string, number>>;
}

export const LibrarySidebar = memo(function LibrarySidebar({
  info,
  libraries,
  selectedLibraryId,
  busy,
  folderIndex,
  currentFolderId,
  expandedIds,
  onAddLibrary,
  onSelectLibrary,
  onRescanLibrary,
  onRemoveLibrary,
  onToggleExpand,
  onSelectFolder,
  checkingUpdate = false,
  onCheckUpdate,
  onOpenSettings,
  bookmarkCount = 0,
  onOpenBookmarks,
  homeOpen = false,
  onToggleHome,
  newCountsByLibrary,
}: LibrarySidebarProps) {
  return (
    <aside className="flex w-80 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/50">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <img
            src="/app-icon.png"
            alt=""
            aria-hidden="true"
            className="h-9 w-9 shrink-0 object-contain"
          />
          <div>
            <h1 className="text-base font-semibold leading-tight text-white">
              Shiori <span className="text-zinc-500">栞</span>
            </h1>
            {info && (
              <p className="text-xs text-zinc-500">
                v{info.version} · {info.supportedFormats.join(", ").toUpperCase()}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="p-4">
        <button
          type="button"
          disabled={busy}
          onClick={onAddLibrary}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
        >
          <FolderPlus className="h-4 w-4" aria-hidden="true" />
          Ajouter un dossier racine
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="space-y-2 px-3 pb-4">
          <p className="px-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">
            Bibliothèques ({libraries.length})
          </p>

          {libraries.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-zinc-500">
              Aucun dossier racine enregistré. Ajoute un dossier de mangas ou d&apos;images pour lancer l&apos;indexation.
            </p>
          ) : (
            libraries.map((lib) => {
              const isSelected = lib.id === selectedLibraryId;
              return (
                <div
                  key={lib.id}
                  className={`rounded-xl border p-3 transition-colors ${
                    isSelected
                      ? "border-rose-500/50 bg-rose-500/10"
                      : "border-zinc-800/80 bg-zinc-900/70 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectLibrary(lib.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <HardDrive
                          className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-medium text-zinc-100">
                          {lib.name}
                        </span>
                        {(newCountsByLibrary?.[lib.id] ?? 0) > 0 && (
                          <span
                            data-testid={`library-new-count-${lib.id}`}
                            className="shrink-0 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300 tabular-nums"
                          >
                            +{newCountsByLibrary?.[lib.id]}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-xs text-zinc-500">
                        {lib.rootDisplay}
                      </p>
                      <p className="mt-1.5 text-xs text-zinc-400">
                        {lib.folderCount} {lib.folderCount > 1 ? "dossiers" : "dossier"} ·{" "}
                        {lib.imageCount} {lib.imageCount > 1 ? "images" : "image"}
                        {!lib.available && (
                          <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                            Hors ligne
                          </span>
                        )}
                      </p>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Actualiser ${lib.name}`}
                        onClick={() => onRescanLibrary(lib.id)}
                        className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Retirer ${lib.name}`}
                        onClick={() => onRemoveLibrary(lib.id)}
                        className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {folderIndex.rootFolder && (
          <div className="border-t border-zinc-800/80 pt-3">
            <FolderTree
              index={folderIndex}
              currentFolderId={currentFolderId}
              expandedIds={expandedIds}
              onToggleExpand={onToggleExpand}
              onSelectFolder={onSelectFolder}
            />
          </div>
        )}
      </div>

      {(onToggleHome || onOpenBookmarks || onCheckUpdate || onOpenSettings) && (
        <div className="space-y-2 border-t border-zinc-800/80 px-3 py-2.5">
          {onToggleHome && (
            <button
              type="button"
              aria-pressed={homeOpen}
              onClick={onToggleHome}
              title="Écran d'accueil (Alt+H)"
              className={`flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                homeOpen
                  ? "border-rose-500/60 bg-rose-500/15 font-medium text-rose-200"
                  : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-rose-500/50 hover:text-white"
              }`}
            >
              <Home className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span>Accueil</span>
            </button>
          )}
          {onOpenBookmarks && (
            <button
              type="button"
              onClick={onOpenBookmarks}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:border-amber-500/50 hover:text-white"
            >
              <Bookmark
                className={`h-3.5 w-3.5 ${
                  bookmarkCount > 0
                    ? "fill-amber-400 text-amber-400"
                    : "text-amber-400"
                }`}
                aria-hidden="true"
              />
              <span>Mes marque-pages</span>
              {bookmarkCount > 0 && (
                <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 tabular-nums">
                  {bookmarkCount}
                </span>
              )}
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
            >
              <Settings className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              Paramètres
            </button>
          )}
          {onCheckUpdate && (
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={onCheckUpdate}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              {checkingUpdate
                ? "Recherche de mise à jour…"
                : "Rechercher une mise à jour"}
            </button>
          )}
        </div>
      )}
    </aside>
  );
});
