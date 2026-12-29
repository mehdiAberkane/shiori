import { type RefObject, memo, useState } from "react";
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpZA,
  BookmarkPlus,
  ChevronRight,
  EyeOff,
  Filter,
  Search,
  Shuffle,
  Star,
  X,
} from "lucide-react";
import type { FolderSortMode, SortDirection } from "../lib/explorer";
import {
  EMPTY_FOLDER_FILTER,
  type FilterStatus,
  type FolderFilterCriteria,
  hasActiveFolderFilter,
} from "../lib/folderFilters";
import { FOLDER_VIEW_MODE_OPTIONS } from "../lib/folderViewModes";
import {
  DEFAULT_THUMB_SCALE,
  MAX_THUMB_SCALE,
  MIN_THUMB_SCALE,
} from "../lib/thumbnailScale";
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
  thumbnailScale?: number;
  onThumbnailScaleChange?: (scale: number) => void;
  onHistoryBack: () => void;
  onHistoryForward: () => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onSearchChange: (value: string) => void;
  onClearSearch: () => void;
  onSortModeChange: (mode: FolderSortMode) => void;
  onToggleSortDirection: () => void;
  combinedFilter?: FolderFilterCriteria;
  onCombinedFilterChange?: (next: FolderFilterCriteria) => void;
  onSaveFilter?: (name: string, criteria: FolderFilterCriteria) => void;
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
  thumbnailScale = DEFAULT_THUMB_SCALE,
  onThumbnailScaleChange,
  onHistoryBack,
  onHistoryForward,
  onOpenFolder,
  onSearchChange,
  onClearSearch,
  onSortModeChange,
  onToggleSortDirection,
  combinedFilter,
  onCombinedFilterChange,
  onSaveFilter,
}: ExplorerToolbarProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterNameDraft, setFilterNameDraft] = useState("");
  const activeFilter = combinedFilter ?? EMPTY_FOLDER_FILTER;
  const isCombinedActive = hasActiveFolderFilter(activeFilter);

  const toggleFilterTag = (tag: string) => {
    if (!onCombinedFilterChange) return;
    const exists = activeFilter.tags.includes(tag);
    onCombinedFilterChange({
      ...activeFilter,
      tags: exists
        ? activeFilter.tags.filter((t) => t !== tag)
        : [...activeFilter.tags, tag],
    });
  };

  return (
    <header className="flex flex-col border-b border-zinc-800/80 bg-zinc-900/40 px-6 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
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

        {onThumbnailScaleChange && (
          <label
            title="Taille des vignettes (Ctrl + molette sur la grille)"
            className="hidden items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300 md:inline-flex"
          >
            <input
              type="range"
              aria-label="Taille des vignettes"
              min={MIN_THUMB_SCALE}
              max={MAX_THUMB_SCALE}
              step={0.05}
              value={thumbnailScale}
              onChange={(e) => onThumbnailScaleChange(Number(e.target.value))}
              className="h-1 w-20 cursor-pointer accent-rose-500"
            />
            <span className="w-8 text-right tabular-nums text-zinc-400">
              {Math.round(thumbnailScale * 100)}%
            </span>
          </label>
        )}

        {onCombinedFilterChange && (
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-label="Filtres combinés"
            onClick={() => setFiltersOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              isCombinedActive || filtersOpen
                ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                : "border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-white"
            }`}
          >
            <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            Filtres
          </button>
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
      </div>

      {filtersOpen && onCombinedFilterChange && (
        <div
          aria-label="Panneau de filtres combinés"
          className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950/90 p-3 text-xs"
        >
          <label className="flex items-center gap-1.5 text-zinc-400">
            <span>État</span>
            <select
              aria-label="Filtrer par état de lecture"
              value={activeFilter.status}
              onChange={(e) =>
                onCombinedFilterChange({
                  ...activeFilter,
                  status: e.target.value as FilterStatus,
                })
              }
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200"
            >
              <option value="all">Tous</option>
              <option value="unread">Non lu</option>
              <option value="in_progress">En cours</option>
              <option value="read">Terminé</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-zinc-400">
            <span>Note min.</span>
            <select
              aria-label="Filtrer par note minimale"
              value={activeFilter.minRating ?? ""}
              onChange={(e) =>
                onCombinedFilterChange({
                  ...activeFilter,
                  minRating: e.target.value ? Number(e.target.value) : null,
                })
              }
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200"
            >
              <option value="">Toutes</option>
              <option value="3">≥ 3★</option>
              <option value="4">≥ 4★</option>
              <option value="5">5★</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-zinc-400">
            <span>Ajouté</span>
            <select
              aria-label="Filtrer par date d'ajout"
              value={activeFilter.addedWithinDays ?? ""}
              onChange={(e) =>
                onCombinedFilterChange({
                  ...activeFilter,
                  addedWithinDays: e.target.value
                    ? Number(e.target.value)
                    : null,
                })
              }
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-200"
            >
              <option value="">Toutes dates</option>
              <option value="7">7 derniers jours</option>
              <option value="30">30 derniers jours</option>
              <option value="90">90 derniers jours</option>
            </select>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-zinc-300">
            <input
              type="checkbox"
              checked={activeFilter.favoritesOnly}
              onChange={(e) =>
                onCombinedFilterChange({
                  ...activeFilter,
                  favoritesOnly: e.target.checked,
                })
              }
              className="h-3.5 w-3.5 accent-amber-500"
            />
            Favoris
          </label>

          {availableTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {availableTags.slice(0, 12).map((tag) => {
                const selected = activeFilter.tags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleFilterTag(tag)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                      selected
                        ? "border-indigo-500 bg-indigo-500/20 text-indigo-200"
                        : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          )}

          {onSaveFilter && isCombinedActive && (
            <div className="ml-auto flex items-center gap-1.5">
              <input
                type="text"
                value={filterNameDraft}
                onChange={(e) => setFilterNameDraft(e.target.value)}
                placeholder="Nom du filtre…"
                aria-label="Nom du filtre à enregistrer"
                className="w-40 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder-zinc-500"
              />
              <button
                type="button"
                disabled={!filterNameDraft.trim()}
                onClick={() => {
                  onSaveFilter(filterNameDraft, activeFilter);
                  setFilterNameDraft("");
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Enregistrer
              </button>
            </div>
          )}

          {isCombinedActive && (
            <button
              type="button"
              onClick={() =>
                onCombinedFilterChange({ ...EMPTY_FOLDER_FILTER, tags: [] })
              }
              className="rounded-lg border border-zinc-800 px-2 py-1 text-zinc-400 hover:text-white"
            >
              Réinitialiser
            </button>
          )}
        </div>
      )}
    </header>
  );
});
