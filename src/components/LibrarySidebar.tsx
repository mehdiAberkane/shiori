import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  BarChart3,
  Bookmark,
  Copy,
  Download,
  Filter,
  FolderPlus,
  HardDrive,
  Home,
  Layers,
  ListVideo,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import type { FolderIndex } from "../lib/explorer";
import type { SavedFolderFilter } from "../lib/folderFilters";
import type { AppInfo, FolderEntry, LibrarySummary } from "../types/catalog";
import { FolderTree } from "./FolderTree";

export const DEFAULT_SIDEBAR_WIDTH = 320;
export const MIN_SIDEBAR_WIDTH = 220;
export const MAX_SIDEBAR_WIDTH = 560;
export const SIDEBAR_WIDTH_STORAGE_KEY = "shiori.sidebarWidth";

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  const viewportCap =
    typeof window !== "undefined" && window.innerWidth >= MIN_SIDEBAR_WIDTH * 2
      ? Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.5))
      : MAX_SIDEBAR_WIDTH;
  return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(viewportCap, width)));
}

function loadSavedSidebarWidth(): number {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_SIDEBAR_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampSidebarWidth(parsed)
      : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function saveSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export type LibrarySyncState = "watching" | "syncing" | "error" | "stopped";

export interface LibrarySyncStatus {
  state: LibrarySyncState;
  lastSyncMs: number | null;
  message?: string | null;
}

function formatSyncTooltip(
  state: LibrarySyncState,
  lastSyncMs: number | null,
  message?: string | null,
): string {
  const base =
    state === "syncing"
      ? "Synchronisation en cours…"
      : state === "error"
        ? `Surveillance en erreur${message ? ` : ${message}` : ""}`
        : state === "stopped"
          ? "Surveillance arrêtée"
          : "À jour (surveillance active)";
  if (lastSyncMs === null) {
    return base;
  }
  const timeStr = new Date(lastSyncMs).toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return `${base} · Dernière synchro à ${timeStr}`;
}

interface LibrarySidebarProps {
  info: AppInfo | null;
  libraries: LibrarySummary[];
  selectedLibraryId: string | null;
  busy: boolean;
  folderIndex: FolderIndex;
  currentFolderId: string | null;
  selectedFolderIds?: ReadonlySet<string>;
  recentlyOpenedIds?: ReadonlySet<string>;
  missingChaptersByFolder?: ReadonlyMap<string, number[]>;
  expandedIds: Set<string>;
  onAddLibrary: () => void;
  onSelectLibrary: (libraryId: string) => void;
  onRescanLibrary: (libraryId: string) => void;
  onRemoveLibrary: (libraryId: string) => void;
  onToggleExpand: (folderId: string) => void;
  onSelectFolder: (
    folder: FolderEntry,
    event?: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  onFolderContextMenu?: (
    folder: FolderEntry,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void;
  onOpenSettings?: () => void;
  bookmarkCount?: number;
  onOpenBookmarks?: () => void;
  readingQueueCount?: number;
  onOpenReadingQueue?: () => void;
  homeOpen?: boolean;
  onToggleHome?: () => void;
  seriesOpen?: boolean;
  onToggleSeries?: () => void;
  statsOpen?: boolean;
  onToggleStats?: () => void;
  duplicatesOpen?: boolean;
  onToggleDuplicates?: () => void;
  savedFilters?: readonly SavedFolderFilter[];
  activeSavedFilterId?: string | null;
  onApplySavedFilter?: (filter: SavedFolderFilter) => void;
  onDeleteSavedFilter?: (filterId: string) => void;
  newCountsByLibrary?: Readonly<Record<string, number>>;
  syncStatusByLibrary?: Readonly<Record<string, LibrarySyncStatus>>;
  watchEnabled?: boolean;
}

export const LibrarySidebar = memo(function LibrarySidebar({
  info,
  libraries,
  selectedLibraryId,
  busy,
  folderIndex,
  currentFolderId,
  selectedFolderIds,
  recentlyOpenedIds,
  missingChaptersByFolder,
  expandedIds,
  onAddLibrary,
  onSelectLibrary,
  onRescanLibrary,
  onRemoveLibrary,
  onToggleExpand,
  onSelectFolder,
  onFolderContextMenu,
  checkingUpdate = false,
  onCheckUpdate,
  onOpenSettings,
  bookmarkCount = 0,
  onOpenBookmarks,
  readingQueueCount = 0,
  onOpenReadingQueue,
  homeOpen = false,
  onToggleHome,
  seriesOpen = false,
  onToggleSeries,
  statsOpen = false,
  onToggleStats,
  duplicatesOpen = false,
  onToggleDuplicates,
  savedFilters = [],
  activeSavedFilterId = null,
  onApplySavedFilter,
  onDeleteSavedFilter,
  newCountsByLibrary,
  syncStatusByLibrary,
  watchEnabled = true,
}: LibrarySidebarProps) {
  const [confirmRemoveLibId, setConfirmRemoveLibId] = useState<string | null>(
    null,
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    loadSavedSidebarWidth,
  );
  const [isResizing, setIsResizing] = useState(false);
  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;

  const commitWidth = useCallback((next: number) => {
    const clamped = clampSidebarWidth(next);
    setSidebarWidth(clamped);
    saveSidebarWidth(clamped);
  }, []);

  const handleResizeStart = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = widthRef.current;
    setIsResizing(true);

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const delta = moveEvent.clientX - startX;
      setSidebarWidth(clampSidebarWidth(startWidth + delta));
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      saveSidebarWidth(widthRef.current);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }, []);

  const handleResizeDoubleClick = useCallback(() => {
    commitWidth(DEFAULT_SIDEBAR_WIDTH);
  }, [commitWidth]);

  const handleResizeKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        commitWidth(widthRef.current - 16);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        commitWidth(widthRef.current + 16);
      } else if (e.key === "Home") {
        e.preventDefault();
        commitWidth(MIN_SIDEBAR_WIDTH);
      } else if (e.key === "End") {
        e.preventDefault();
        commitWidth(MAX_SIDEBAR_WIDTH);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        commitWidth(DEFAULT_SIDEBAR_WIDTH);
      }
    },
    [commitWidth],
  );

  useEffect(() => {
    const handleWindowResize = () => {
      setSidebarWidth((prev) => clampSidebarWidth(prev));
    };
    window.addEventListener("resize", handleWindowResize);
    return () => window.removeEventListener("resize", handleWindowResize);
  }, []);

  return (
    <aside
      style={{ width: `${sidebarWidth}px` }}
      className="relative flex shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/50"
    >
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
              const sync = syncStatusByLibrary?.[lib.id];
              const effectiveState: LibrarySyncState =
                sync?.state ?? (watchEnabled ? "watching" : "stopped");
              const tooltip = formatSyncTooltip(
                effectiveState,
                sync?.lastSyncMs ?? null,
                sync?.message,
              );
              const dotClass =
                effectiveState === "syncing"
                  ? "bg-amber-400 animate-pulse"
                  : effectiveState === "error"
                    ? "bg-rose-500"
                    : effectiveState === "stopped"
                      ? "bg-zinc-500"
                      : "bg-emerald-400";
              const shortSyncTime =
                sync?.lastSyncMs != null
                  ? new Date(sync.lastSyncMs).toLocaleTimeString("fr-FR", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : null;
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
                      title={tooltip}
                      onClick={() => onSelectLibrary(lib.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          data-testid={`library-sync-dot-${lib.id}`}
                          data-sync-state={effectiveState}
                          title={tooltip}
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`}
                        />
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
                      <p className="mt-1.5 flex flex-wrap items-center gap-x-1 text-xs text-zinc-400">
                        <span>
                          {lib.folderCount} {lib.folderCount > 1 ? "dossiers" : "dossier"} ·{" "}
                          {lib.imageCount} {lib.imageCount > 1 ? "images" : "image"}
                        </span>
                        {effectiveState === "syncing" ? (
                          <span
                            data-testid={`library-sync-time-${lib.id}`}
                            className="text-amber-300"
                          >
                            · Synchro…
                          </span>
                        ) : (
                          shortSyncTime && (
                            <span
                              data-testid={`library-sync-time-${lib.id}`}
                              className="text-zinc-500 tabular-nums"
                            >
                              · Synchro {shortSyncTime}
                            </span>
                          )
                        )}
                        {!lib.available && (
                          <span className="ml-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                            Hors ligne
                          </span>
                        )}
                      </p>
                    </button>

                    <div className="flex items-center gap-1">
                      {confirmRemoveLibId === lib.id ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Confirmer le retrait de ${lib.name}`}
                            onClick={() => {
                              setConfirmRemoveLibId(null);
                              onRemoveLibrary(lib.id);
                            }}
                            className="rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-rose-500 disabled:opacity-40"
                          >
                            Retirer ?
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Annuler le retrait de ${lib.name}`}
                            onClick={() => setConfirmRemoveLibId(null)}
                            className="rounded-lg border border-zinc-700 px-1.5 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 disabled:opacity-40"
                          >
                            Annuler
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Actualiser ${lib.name}`}
                            title="Actualiser la bibliothèque (F5)"
                            onClick={() => onRescanLibrary(lib.id)}
                            className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Retirer ${lib.name}`}
                            onClick={() => setConfirmRemoveLibId(lib.id)}
                            className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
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
              selectedFolderIds={selectedFolderIds}
              recentlyOpenedIds={recentlyOpenedIds}
              missingChaptersByFolder={missingChaptersByFolder}
              expandedIds={expandedIds}
              onToggleExpand={onToggleExpand}
              onSelectFolder={onSelectFolder}
              onFolderContextMenu={onFolderContextMenu}
            />
          </div>
        )}
      </div>

      {savedFilters.length > 0 && onApplySavedFilter && (
        <div className="border-t border-zinc-800/80 px-3 py-2.5">
          <p className="mb-1.5 px-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
            Filtres enregistrés
          </p>
          <div className="space-y-1">
            {savedFilters.map((flt) => {
              const isActive = flt.id === activeSavedFilterId;
              return (
                <div
                  key={flt.id}
                  className="flex items-center justify-between gap-1"
                >
                  <button
                    type="button"
                    onClick={() => onApplySavedFilter(flt)}
                    className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition-colors ${
                      isActive
                        ? "bg-indigo-500/20 font-medium text-indigo-200"
                        : "text-zinc-300 hover:bg-zinc-800/70 hover:text-white"
                    }`}
                  >
                    <Filter className="h-3 w-3 shrink-0 text-indigo-400" aria-hidden="true" />
                    <span className="truncate">{flt.name}</span>
                  </button>
                  {onDeleteSavedFilter && (
                    <button
                      type="button"
                      aria-label={`Supprimer le filtre ${flt.name}`}
                      onClick={() => onDeleteSavedFilter(flt.id)}
                      className="rounded p-1 text-zinc-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(onToggleHome || onToggleSeries || onToggleStats || onToggleDuplicates || onOpenReadingQueue || onOpenBookmarks || onCheckUpdate || onOpenSettings) && (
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
          {onToggleSeries && (
            <button
              type="button"
              aria-pressed={seriesOpen}
              onClick={onToggleSeries}
              title="Vue Séries et progression"
              className={`flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                seriesOpen
                  ? "border-indigo-500/60 bg-indigo-500/15 font-medium text-indigo-200"
                  : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-indigo-500/50 hover:text-white"
              }`}
            >
              <Layers className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
              <span>Séries</span>
            </button>
          )}
          {onToggleStats && (
            <button
              type="button"
              aria-pressed={statsOpen}
              onClick={onToggleStats}
              title="Statistiques de lecture"
              className={`flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                statsOpen
                  ? "border-emerald-500/60 bg-emerald-500/15 font-medium text-emerald-200"
                  : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-emerald-500/50 hover:text-white"
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>Statistiques</span>
            </button>
          )}
          {onToggleDuplicates && (
            <button
              type="button"
              aria-pressed={duplicatesOpen}
              onClick={onToggleDuplicates}
              title="Détecter les doublons"
              className={`flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                duplicatesOpen
                  ? "border-amber-500/60 bg-amber-500/15 font-medium text-amber-200"
                  : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-amber-500/50 hover:text-white"
              }`}
            >
              <Copy className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              <span>Doublons</span>
            </button>
          )}
          {onOpenReadingQueue && (
            <button
              type="button"
              onClick={onOpenReadingQueue}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:border-rose-500/50 hover:text-white"
            >
              <ListVideo
                className="h-3.5 w-3.5 text-rose-400"
                aria-hidden="true"
              />
              <span>À lire ensuite</span>
              {readingQueueCount > 0 && (
                <span
                  data-testid="sidebar-queue-badge"
                  className="rounded-full bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300 tabular-nums"
                >
                  {readingQueueCount}
                </span>
              )}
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
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Redimensionner la barre latérale"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        title="Glisser pour redimensionner la barre latérale (double-clic pour réinitialiser)"
        onMouseDown={handleResizeStart}
        onDoubleClick={handleResizeDoubleClick}
        onKeyDown={handleResizeKeyDown}
        className={`group absolute top-0 -right-1 z-20 flex h-full w-2.5 cursor-col-resize items-center justify-center focus:outline-none ${
          isResizing ? "bg-rose-500/20" : ""
        }`}
      >
        <div
          className={`h-full w-0.5 transition-colors ${
            isResizing
              ? "bg-rose-500"
              : "bg-transparent group-hover:bg-rose-500/70 group-focus-visible:bg-rose-500"
          }`}
        />
      </div>
    </aside>
  );
});
