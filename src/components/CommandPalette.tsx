import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Command,
  Folder,
  FolderPlus,
  HelpCircle,
  Image as ImageIcon,
  Search,
  Settings,
  Shuffle,
  X,
} from "lucide-react";
import {
  type GlobalFolderItem,
  normalizeForSearch,
  rankGlobalFolders,
  scoreFuzzyMatch,
} from "../lib/globalSearch";
import type { SavedFolderFilter } from "../lib/folderFilters";
import type {
  DefaultReadingMode,
  ImageSearchHit,
} from "../types/catalog";

export interface PaletteAction {
  id: string;
  label: string;
  description: string;
  kind: "action";
  icon: "resume" | "random" | "add" | "settings" | "mode" | "shortcuts";
  onExecute: () => void;
}

interface PaletteFolderOption {
  id: string;
  kind: "folder";
  item: GlobalFolderItem;
}

interface PaletteImageOption {
  id: string;
  kind: "image";
  hit: ImageSearchHit;
}

type PaletteOption = PaletteAction | PaletteFolderOption | PaletteImageOption;

interface CommandPaletteProps {
  open: boolean;
  folders: readonly GlobalFolderItem[];
  recentFolderIds: readonly string[];
  canResumeLastReading: boolean;
  onClose: () => void;
  onSelectFolder: (item: GlobalFolderItem) => void;
  onSelectImage: (hit: ImageSearchHit) => void;
  onSearchImages: (query: string) => Promise<ImageSearchHit[]>;
  onResumeLastReading: () => void;
  onOpenRandomFolder: () => void;
  onAddLibrary: () => void;
  onOpenSettings: () => void;
  onChangeDefaultReadingMode: (mode: DefaultReadingMode) => void;
  onOpenShortcutsHelp: () => void;
  savedFilters?: readonly SavedFolderFilter[];
  onApplySavedFilter?: (filter: SavedFolderFilter) => void;
}

export function CommandPalette({
  open,
  folders,
  recentFolderIds,
  canResumeLastReading,
  onClose,
  onSelectFolder,
  onSelectImage,
  onSearchImages,
  onResumeLastReading,
  onOpenRandomFolder,
  onAddLibrary,
  onOpenSettings,
  onChangeDefaultReadingMode,
  onOpenShortcutsHelp,
  savedFilters = [],
  onApplySavedFilter,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [includeImages, setIncludeImages] = useState(false);
  const [imageHits, setImageHits] = useState<ImageSearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setImageHits([]);
    setActiveIndex(0);
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open || !includeImages || deferredQuery.trim().length < 2) {
      setImageHits([]);
      return;
    }
    let active = true;
    void onSearchImages(deferredQuery.trim())
      .then((hits) => {
        if (active) setImageHits(hits);
      })
      .catch(() => {
        if (active) setImageHits([]);
      });
    return () => {
      active = false;
    };
  }, [deferredQuery, includeImages, onSearchImages, open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [];
    if (canResumeLastReading) {
      list.push({
        id: "act_resume",
        label: "Reprendre la dernière lecture",
        description: "Ouvre le dernier chapitre consulté à la page en cours",
        kind: "action",
        icon: "resume",
        onExecute: onResumeLastReading,
      });
    }
    list.push(
      {
        id: "act_random",
        label: "Ouvrir un dossier au hasard",
        description: "Choisit aléatoirement un chapitre lisible",
        kind: "action",
        icon: "random",
        onExecute: onOpenRandomFolder,
      },
      {
        id: "act_add_lib",
        label: "Ajouter une bibliothèque",
        description: "Enregistre un nouveau dossier racine",
        kind: "action",
        icon: "add",
        onExecute: onAddLibrary,
      },
      {
        id: "act_mode_single",
        label: "Mode de lecture : Page simple",
        description: "Définit le mode page simple par défaut",
        kind: "action",
        icon: "mode",
        onExecute: () => onChangeDefaultReadingMode("single"),
      },
      {
        id: "act_mode_double",
        label: "Mode de lecture : Double page",
        description: "Définit le mode double page par défaut",
        kind: "action",
        icon: "mode",
        onExecute: () => onChangeDefaultReadingMode("double"),
      },
      {
        id: "act_mode_webtoon",
        label: "Mode de lecture : Webtoon continu",
        description: "Définit le mode webtoon par défaut",
        kind: "action",
        icon: "mode",
        onExecute: () => onChangeDefaultReadingMode("webtoon"),
      },
      {
        id: "act_settings",
        label: "Ouvrir les paramètres globaux",
        description: "Thème, accent, lecture, cache et mises à jour",
        kind: "action",
        icon: "settings",
        onExecute: onOpenSettings,
      },
      {
        id: "act_shortcuts",
        label: "Afficher l'aide des raccourcis clavier",
        description: "Liste complète des raccourcis (?)",
        kind: "action",
        icon: "shortcuts",
        onExecute: onOpenShortcutsHelp,
      },
    );
    if (onApplySavedFilter) {
      for (const flt of savedFilters) {
        list.push({
          id: `act_filter_${flt.id}`,
          label: `Filtre : ${flt.name}`,
          description: "Appliquer ce filtre enregistré dans l'explorateur",
          kind: "action",
          icon: "mode",
          onExecute: () => onApplySavedFilter(flt),
        });
      }
    }
    return list;
  }, [
    canResumeLastReading,
    onAddLibrary,
    onApplySavedFilter,
    onChangeDefaultReadingMode,
    onOpenRandomFolder,
    onOpenSettings,
    onOpenShortcutsHelp,
    onResumeLastReading,
    savedFilters,
  ]);

  const options = useMemo<PaletteOption[]>(() => {
    const qNorm = normalizeForSearch(deferredQuery);
    const matchingActions = qNorm
      ? actions.filter(
          (a) =>
            scoreFuzzyMatch(qNorm, normalizeForSearch(a.label)) > 0 ||
            scoreFuzzyMatch(qNorm, normalizeForSearch(a.description)) > 0,
        )
      : actions;

    const rankedFolders = rankGlobalFolders(
      folders,
      deferredQuery,
      recentFolderIds,
      20,
    ).map<PaletteFolderOption>((r) => ({
      id: `fld_${r.item.folderId}`,
      kind: "folder",
      item: r.item,
    }));

    const mappedImages = imageHits.map<PaletteImageOption>((hit) => ({
      id: `img_${hit.imageId}`,
      kind: "image",
      hit,
    }));

    return [...matchingActions, ...rankedFolders, ...mappedImages];
  }, [actions, deferredQuery, folders, imageHits, recentFolderIds]);

  const safeActiveIndex =
    options.length > 0 ? Math.min(activeIndex, options.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    const activeEl = listboxRef.current?.querySelector<HTMLElement>(
      "[role='option'][aria-selected='true']",
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [open, safeActiveIndex]);

  const executeOption = (opt: PaletteOption) => {
    onClose();
    if (opt.kind === "action") {
      opt.onExecute();
    } else if (opt.kind === "folder") {
      onSelectFolder(opt.item);
    } else {
      onSelectImage(opt.hit);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Palette de commandes"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-20"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-900 shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-zinc-800 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (options.length > 0) {
                  setActiveIndex((prev) => (prev + 1) % options.length);
                }
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (options.length > 0) {
                  setActiveIndex(
                    (prev) => (prev - 1 + options.length) % options.length,
                  );
                }
              } else if (e.key === "Enter" && options[safeActiveIndex]) {
                e.preventDefault();
                executeOption(options[safeActiveIndex]);
              }
            }}
            placeholder="Rechercher un dossier (toutes bibliothèques) ou une action…"
            aria-label="Rechercher dans la palette"
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            aria-label="Fermer la palette"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-950/40 px-4 py-1.5 text-[11px] text-zinc-400">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={includeImages}
              onChange={(e) => setIncludeImages(e.target.checked)}
              className="h-3.5 w-3.5 accent-rose-500"
            />
            Inclure les noms de fichiers images
          </label>
          <span>↑↓ naviguer · Entrée exécuter · Échap fermer</span>
        </div>

        <div
          ref={listboxRef}
          role="listbox"
          aria-label="Résultats de la palette"
          className="flex-1 overflow-y-auto p-2"
        >
          {options.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-zinc-500">
              Aucun résultat pour « {query.trim()} ».
            </p>
          ) : (
            options.map((opt, idx) => {
              const selected = idx === safeActiveIndex;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeOption(opt)}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                    selected
                      ? "bg-rose-500/20 text-white"
                      : "text-zinc-300 hover:bg-zinc-800/70"
                  }`}
                >
                  {opt.kind === "action" && (
                    <>
                      <div className="flex min-w-0 items-center gap-2.5">
                        {opt.icon === "resume" && (
                          <BookOpen className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                        )}
                        {opt.icon === "random" && (
                          <Shuffle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                        )}
                        {opt.icon === "add" && (
                          <FolderPlus className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                        )}
                        {opt.icon === "settings" && (
                          <Settings className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                        )}
                        {opt.icon === "mode" && (
                          <Command className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                        )}
                        {opt.icon === "shortcuts" && (
                          <HelpCircle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          <p className="truncate font-medium text-zinc-100">
                            {opt.label}
                          </p>
                          <p className="truncate text-[11px] text-zinc-400">
                            {opt.description}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        Action
                      </span>
                    </>
                  )}

                  {opt.kind === "folder" && (
                    <>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Folder className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-zinc-100">
                            {opt.item.folderName}
                          </p>
                          {opt.item.relativePath &&
                            opt.item.relativePath !== opt.item.folderName && (
                              <p className="truncate text-[11px] text-zinc-400">
                                {opt.item.relativePath}
                              </p>
                            )}
                        </div>
                      </div>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {opt.item.libraryName}
                      </span>
                    </>
                  )}

                  {opt.kind === "image" && (
                    <>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ImageIcon className="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-zinc-100">
                            {opt.hit.imageName}
                          </p>
                          <p className="truncate text-[11px] text-zinc-400">
                            {opt.hit.folderName} · p. {opt.hit.pageIndex + 1}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {opt.hit.libraryName}
                      </span>
                    </>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
