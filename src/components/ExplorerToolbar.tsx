import { type RefObject, memo } from "react";
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpZA,
  ChevronRight,
  EyeOff,
  Search,
  Shuffle,
  Star,
  X,
} from "lucide-react";
import type { FolderSortMode, SortDirection } from "../lib/explorer";
import { FOLDER_VIEW_MODE_OPTIONS } from "../lib/folderViewModes";
import type { FolderEntry, FolderViewMode } from "../types/catalog";

interface ExplorerToolbarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  parentFolder: FolderEntry | null;
  breadcrumb: FolderEntry[];
  searchQuery: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  sortMode: FolderSortMode;
  sortDirection: SortDirection;
  favoritesOnly?: boolean;
  favoritesCount?: number;
  onToggleFavoritesOnly?: () => void;
  unreadOnly?: boolean;
  onToggleUnreadOnly?: () => void;
  availableTags?: readonly string[];
  selectedTag?: string | null;
  onSelectTag?: (tag: string | null) => void;
  onOpenRandomFolder?: () => void;
  canOpenRandom?: boolean;
  folderViewMode?: FolderViewMode;
  onFolderViewModeChange?: (mode: FolderViewMode) => void;
  onHistoryBack: () => void;
  onHistoryForward: () => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onSearchChange: (value: string) => void;
  onClearSearch: () => void;
  onSortModeChange: (mode: FolderSortMode) => void;
  onToggleSortDirection: () => void;
}

export const ExplorerToolbar = memo(function ExplorerToolbar({
  canGoBack,
  canGoForward,
  parentFolder,
  breadcrumb,
  searchQuery,
  searchInputRef,
  sortMode,
  sortDirection,
  favoritesOnly = false,
  favoritesCount = 0,
  onToggleFavoritesOnly,
  unreadOnly = false,
  onToggleUnreadOnly,
  availableTags = [],
  selectedTag = null,
  onSelectTag,
  onOpenRandomFolder,
  canOpenRandom = false,
  folderViewMode = "grid-md",
  onFolderViewModeChange,
  onHistoryBack,
  onHistoryForward,
  onOpenFolder,
  onSearchChange,
  onClearSearch,
  onSortModeChange,
  onToggleSortDirection,
}: ExplorerToolbarProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-900/40 px-6 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canGoBack}
            aria-label="Précédent"
            title="Précédent (Alt+← ou bouton souris)"
            onClick={onHistoryBack}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white disabled:opacity-35"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            aria-label="Suivant"
            title="Suivant (Alt+→ ou bouton souris)"
            onClick={onHistoryForward}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white disabled:opacity-35"
          >
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!parentFolder}
            aria-label="Dossier parent"
            title="Dossier parent (Retour arrière)"
            onClick={() => parentFolder && onOpenFolder(parentFolder)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white disabled:opacity-35"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="Fil d'Ariane" className="min-w-0">
          <ol className="flex flex-wrap items-center gap-1 text-xs">
            {breadcrumb.map((crumb, idx) => {
              const isLast = idx === breadcrumb.length - 1;
              return (
                <li key={crumb.id} className="flex items-center gap-1">
                  {idx > 0 && (
                    <ChevronRight
                      className="h-3.5 w-3.5 text-zinc-600"
                      aria-hidden="true"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenFolder(crumb)}
                    className={`max-w-[200px] truncate rounded px-1.5 py-0.5 transition-colors ${
                      isLast
                        ? "font-semibold text-white"
                        : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    }`}
                  >
                    {crumb.name}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </div>

      <div className="flex items-center gap-2">
        {onToggleFavoritesOnly && (
          <button
            type="button"
            aria-pressed={favoritesOnly}
            onClick={onToggleFavoritesOnly}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              favoritesOnly
                ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                : "border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-white"
            }`}
          >
            <Star
              className="h-3.5 w-3.5"
              fill={favoritesOnly ? "currentColor" : "none"}
              aria-hidden="true"
            />
            Favoris{" "}
            {favoritesCount > 0 && (
              <span className="rounded bg-zinc-800/80 px-1.5 py-0.2 text-[10px] text-zinc-200">
                {favoritesCount}
              </span>
            )}
          </button>
        )}
        {onToggleUnreadOnly && (
          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={onToggleUnreadOnly}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              unreadOnly
                ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                : "border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-white"
            }`}
          >
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            Non lus
          </button>
        )}
        {onSelectTag && availableTags.length > 0 && (
          <select
            aria-label="Filtrer par tag"
            value={selectedTag ?? ""}
            onChange={(e) => onSelectTag(e.target.value || null)}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-rose-500/60 focus:outline-none"
          >
            <option value="">Tous les tags</option>
            {availableTags.map((tag) => (
              <option key={tag} value={tag}>
                #{tag}
              </option>
            ))}
          </select>
        )}
        {onOpenRandomFolder && (
          <button
            type="button"
            disabled={!canOpenRandom}
            aria-label="Ouvrir un dossier au hasard"
            title="Ouvrir un dossier au hasard selon les filtres actifs"
            onClick={onOpenRandomFolder}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-rose-500/60 hover:text-white disabled:opacity-40"
          >
            <Shuffle className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            Aléatoire
          </button>
        )}
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Rechercher un dossier… (Ctrl+F)"
            aria-label="Rechercher un dossier"
            className="w-64 rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pr-7 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500/60 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Effacer la recherche"
              onClick={onClearSearch}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <select
          aria-label="Trier les dossiers"
          value={sortMode}
          onChange={(e) => onSortModeChange(e.target.value as FolderSortMode)}
          className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-rose-500/60 focus:outline-none"
        >
          <option value="natural">Tri naturel</option>
          <option value="added">Date d&apos;ajout</option>
          <option value="rating">Note (étoiles)</option>
          <option value="pages">Nombre de pages</option>
          <option value="progress">Progression</option>
          <option value="updated">Récemment modifié</option>
          <option value="subfolders">Sous-dossiers</option>
        </select>

        {onFolderViewModeChange && (
          <select
            aria-label="Mode d'affichage des dossiers"
            value={folderViewMode}
            onChange={(e) =>
              onFolderViewModeChange(e.target.value as FolderViewMode)
            }
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-rose-500/60 focus:outline-none"
          >
            {FOLDER_VIEW_MODE_OPTIONS.map((opt) => (
              <option key={opt.mode} value={opt.mode}>
                {opt.label}
              </option>
            ))}
          </select>
        )}

        <button
          type="button"
          aria-label={
            sortDirection === "asc"
              ? "Ordre croissant (inverser)"
              : "Ordre décroissant (inverser)"
          }
          onClick={onToggleSortDirection}
          className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
        >
          {sortDirection === "asc" ? (
            <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ArrowUpZA className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
});
