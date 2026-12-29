import {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BookOpen,
  CheckCircle2,
  Circle,
  ClipboardPaste,
  Download,
  FolderOpen,
  Loader2,
  RefreshCw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { QueuedFolderItem } from "./components/ReadingQueueModal";
const BookmarksModal = lazy(() =>
  import("./components/BookmarksModal").then((m) => ({
    default: m.BookmarksModal,
  })),
);
const ReadingQueueModal = lazy(() =>
  import("./components/ReadingQueueModal").then((m) => ({
    default: m.ReadingQueueModal,
  })),
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({
    default: m.CommandPalette,
  })),
);
const DuplicatesView = lazy(() =>
  import("./components/DuplicatesView").then((m) => ({
    default: m.DuplicatesView,
  })),
);
const StatsView = lazy(() =>
  import("./components/StatsView").then((m) => ({ default: m.StatsView })),
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  })),
);
const ShortcutsHelpModal = lazy(() =>
  import("./components/ShortcutsHelpModal").then((m) => ({
    default: m.ShortcutsHelpModal,
  })),
);
const PerfDiagnosticsPanel = lazy(() =>
  import("./components/PerfDiagnosticsPanel").then((m) => ({
    default: m.PerfDiagnosticsPanel,
  })),
);
import {
  DEFAULT_FOLDER_IMAGES_CACHE_CAPACITY,
  FolderImagesLruCache,
} from "./lib/folderImagesCache";
import {
  enqueueFolders,
  moveQueueItem,
  removeFromQueue,
  reorderQueueItem,
  resolveNextQueuedFolderId,
} from "./lib/readingQueue";
import { getWindowFullscreen, setWindowFullscreen } from "./services/window";
import { ExplorerToolbar } from "./components/ExplorerToolbar";
import { FolderMetadataBar } from "./components/FolderMetadataBar";
import { HomeView } from "./components/HomeView";
import {
  FolderContextMenu,
  type FolderContextMenuState,
  isArchiveFolderName,
  RenameFolderDialog,
  QuickCopyConflictDialog,
  TrashConfirmDialog,
  TrashImagesConfirmDialog,
} from "./components/FolderActionDialogs";
import {
  ImageViewer,
  type ViewerSessionState,
} from "./components/ImageViewer";
import {
  LibrarySidebar,
  type LibrarySyncStatus,
} from "./components/LibrarySidebar";
import {
  QuickLookOverlay,
  type QuickLookState,
} from "./components/QuickLookOverlay";
import { SeriesView } from "./components/SeriesView";
import {
  MAX_PAGE_DWELL_MS,
  type ReadingLogEntry,
  appendReadingDelta,
  clearReadingLog,
  computeReadingStats,
  formatLocalDayKey,
  loadReadingLog,
  saveReadingLog,
} from "./lib/readingStats";
import {
  buildMissingChaptersByFolderMap,
  buildReadStatusUndoBatch,
  buildSeriesList,
  formatMissingChaptersList,
  type ReadStatusUndoBatch,
  type SeriesSummary,
} from "./lib/series";
import { buildSubfolderMosaicCovers } from "./lib/folderPreview";
import {
  DEFAULT_THUMB_SCALE,
  type ThumbnailScaleModeKey,
  loadThumbnailScales,
  saveThumbnailScale,
} from "./lib/thumbnailScale";
import {
  EMPTY_FOLDER_FILTER,
  type FolderFilterCriteria,
  type SavedFolderFilter,
  applyCombinedFolderFilter,
  hasActiveFolderFilter,
  loadSavedFilters,
  saveSavedFilters,
  upsertSavedFilter,
} from "./lib/folderFilters";
import {
  type ShortcutMap,
  loadCustomShortcuts,
  saveCustomShortcuts,
} from "./lib/customShortcuts";
import { VirtualizedFolderGrid } from "./components/VirtualizedFolderGrid";
import { VirtualizedImageGrid } from "./components/VirtualizedImageGrid";
import {
  type FolderSortMode,
  type SortDirection,
  buildFolderIndex,
  getBreadcrumb,
  getVisibleFolders,
  normalizeSearchText,
  sortFolders,
} from "./lib/explorer";
import { type TagColorKey, pickRandomFolder } from "./lib/folderTags";
import { EMPTY_HOME_DASHBOARD, buildHomeDashboard } from "./lib/homeDashboard";
import {
  type FolderHistoryState,
  canGoBackFolderHistory,
  canGoForwardFolderHistory,
  createFolderHistory,
  goBackFolderHistory,
  goForwardFolderHistory,
  pushFolderHistory,
} from "./lib/folderHistory";
import {
  type GlobalFolderItem,
  normalizeForSearch,
} from "./lib/globalSearch";
import {
  findAdjacentReadableFolder,
  getFolderReadingStatus,
  getResumePageIndex,
} from "./lib/readingProgress";
import {
  type FolderSelectionState,
  applyFolderSelectionClick,
  collectVisibleTreeFolderIds,
  createEmptyFolderSelection,
  pruneFolderSelection,
  selectAllFolders,
} from "./lib/folderSelection";
import {
  type RecentlyOpenedMap,
  getRecentlyOpenedFolderIds,
  loadRecentlyOpenedFolders,
  markFolderRecentlyOpened,
  saveRecentlyOpenedFolders,
} from "./lib/recentlyOpenedFolders";
import { readScrollPosition, recordScrollPosition } from "./lib/scrollMemory";
import {
  type AppInfo,
  type AppSettings,
  type FolderEntry,
  type ImageEntry,
  type ImageSearchHit,
  type LibrarySummary,
  type ReadingProgress,
  type ScanProgressEvent,
  type ThumbnailCacheStats,
  type UpdateInfo,
  addLibrary,
  cancelPendingThumbs,
  checkForUpdate,
  clearQuickCopyDestination,
  clearThumbnailCache,
  convertFolderToCbzViaDialog,
  copyOrMoveFolder,
  dismissMetadataLoadWarning,
  dismissTemporarySession,
  exportFolderViaDialog,
  exportReadingDataViaDialog,
  extractArchiveFolderViaDialog,
  findDuplicateFolders,
  getAppInfo,
  getFolderComicInfo,
  getAppSettings,
  getMetadataLoadWarning,
  getQuickCopyDestination,
  getReadingQueue,
  getThumbnailCacheStats,
  getThumbnailUrl,
  getViewImageUrl,
  importReadingDataViaDialog,
  installLatestUpdate,
  listBookmarks,
  listFavoriteFolders,
  listFolderImages,
  listFolderMetadata,
  listLibraries,
  listLibraryFolders,
  listReadingProgress,
  listTagColors,
  pickQuickCopyDestination,
  promoteTemporarySession,
  quickCopyFolder,
  quickCopyImage,
  removeBookmark,
  removeLibrary,
  renameFolder,
  rescanLibrary,
  resetAppSettings,
  restoreLatestMetadataBackup,
  searchGlobalImages,
  setFolderCustomCover,
  setFolderFavorite,
  setFolderRating,
  setFolderReadStatus,
  setFolderReadingPreferences,
  setFolderTags,
  setReadingQueue,
  setTagColor,
  subscribeExternalOpenEvents,
  subscribeFolderImagesUpdatedEvents,
  subscribeFolderLoadProgressEvents,
  subscribeLibraryChangedEvents,
  subscribeScanEvents,
  subscribeUpdateProgressEvents,
  subscribeWatcherStatusEvents,
  takePendingExternalOpen,
  trashFolder,
  trashImages,
  updateAppSettings,
  updateReadingProgress,
  upsertBookmark,
  warmFolderThumbnails,
} from "./services/backend";
import {
  DEFAULT_APP_SETTINGS,
  type ComicInfo,
  type DefaultReadingMode,
  type DuplicateGroup,
  type DuplicateItem,
  type ExternalOpenEvent,
  type FolderClipboard,
  type FolderMetadata,
  type FolderViewMode,
  type MetadataLoadWarning,
  type PageBookmark,
  type UpdateProgressEvent,
} from "./types/catalog";

export const STATUS_BANNER_AUTO_HIDE_MS = 4500;

const WATCHER_REFRESH_COALESCE_MS = 350;
const FOCUS_RECOVERY_MIN_INTERVAL_MS = 5000;

function areImageListsEqual(
  prev: readonly ImageEntry[],
  next: readonly ImageEntry[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.sizeBytes !== b.sizeBytes ||
      a.modifiedMs !== b.modifiedMs
    ) {
      return false;
    }
  }
  return true;
}

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [libraries, setLibraries] = useState<LibrarySummary[]>([]);
  const [selectedLibraryId, setSelectedLibraryId] = useState<string | null>(null);
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [folderHistory, setFolderHistory] = useState<FolderHistoryState>(() =>
    createFolderHistory(null),
  );
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [images, setImages] = useState<ImageEntry[]>([]);
  const imagesRef = useRef<ImageEntry[]>(images);
  imagesRef.current = images;
  const [viewerPageIndex, setViewerPageIndex] = useState<number | null>(null);
  const viewerPageIndexRef = useRef<number | null>(null);
  viewerPageIndexRef.current = viewerPageIndex;
  const viewerSessionRef = useRef<
    (ViewerSessionState & { seriesFolderId: string | null }) | null
  >(null);
  const viewerInitialSeriesPrefsRef = useRef<{
    seriesFolderId: string;
    readingMode: AppSettings["defaultReadingMode"];
    readingDirection: AppSettings["defaultReadingDirection"];
    fitMode: AppSettings["defaultFitMode"];
    isolateCover: boolean;
    scalingFilter: "smooth" | "crisp" | "pixelated";
  } | null>(null);
  const [temporarySession, setTemporarySession] =
    useState<ExternalOpenEvent | null>(null);
  const [progressByFolder, setProgressByFolder] = useState<
    Record<string, ReadingProgress>
  >({});
  const progressByFolderRef = useRef(progressByFolder);
  progressByFolderRef.current = progressByFolder;
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [metadataByFolder, setMetadataByFolder] = useState<
    Record<string, FolderMetadata>
  >({});
  const [tagColors, setTagColors] = useState<Record<string, string>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<FolderSortMode>("natural");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const [folderLoadState, setFolderLoadState] = useState<{
    folderId: string;
    folderName: string;
    loaded: number;
    total: number;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clipboard, setClipboard] = useState<FolderClipboard | null>(null);
  const [contextMenu, setContextMenu] = useState<FolderContextMenuState | null>(null);
  const [renameTarget, setRenameTarget] = useState<FolderEntry | null>(null);
  const [trashTargets, setTrashTargets] = useState<FolderEntry[]>([]);
  const [trashImageTargets, setTrashImageTargets] = useState<ImageEntry[]>([]);
  const [quickCopyConflict, setQuickCopyConflict] = useState<{
    folder: FolderEntry;
    existingName: string;
  } | null>(null);
  const [folderSelection, setFolderSelection] = useState<FolderSelectionState>(
    createEmptyFolderSelection,
  );
  const [imageSelection, setImageSelection] = useState<FolderSelectionState>(
    createEmptyFolderSelection,
  );
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] =
    useState<UpdateProgressEvent | null>(null);
  const [metadataLoadWarning, setMetadataLoadWarning] =
    useState<MetadataLoadWarning | null>(null);
  const [restoringMetadataBackup, setRestoringMetadataBackup] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customShortcuts, setCustomShortcuts] = useState<ShortcutMap>(
    loadCustomShortcuts,
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [perfPanelOpen, setPerfPanelOpen] = useState(false);
  const [quickLook, setQuickLook] = useState<QuickLookState | null>(null);
  const [thumbnailScales, setThumbnailScales] = useState<
    Partial<Record<ThumbnailScaleModeKey, number>>
  >(() => loadThumbnailScales());

  const handleThumbnailScaleChange = useCallback(
    (mode: ThumbnailScaleModeKey, nextScale: number) => {
      setThumbnailScales(saveThumbnailScale(mode, nextScale));
    },
    [],
  );
  const [lastFolderOpenMs, setLastFolderOpenMs] = useState<number | null>(null);
  const [lastFolderOpenSource, setLastFolderOpenSource] = useState<
    "cache" | "ipc" | null
  >(null);
  const [lastScanDurationMs, setLastScanDurationMs] = useState<number | null>(
    null,
  );
  const [globalFolders, setGlobalFolders] = useState<GlobalFolderItem[]>([]);
  const [recentFolderIds, setRecentFolderIds] = useState<string[]>([]);
  const [recentlyOpenedMap, setRecentlyOpenedMap] = useState<RecentlyOpenedMap>(
    () => loadRecentlyOpenedFolders(),
  );
  const [cacheStats, setCacheStats] = useState<ThumbnailCacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [quickCopyDestination, setQuickCopyDestination] = useState<string | null>(
    null,
  );
  const [bookmarks, setBookmarks] = useState<PageBookmark[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [readingQueue, setReadingQueueState] = useState<string[]>([]);
  const readingQueueRef = useRef<string[]>([]);
  readingQueueRef.current = readingQueue;
  const [readingQueueOpen, setReadingQueueOpen] = useState(false);
  const [queuePlaybackActive, setQueuePlaybackActive] = useState(false);
  const queuePlaybackActiveRef = useRef(false);
  queuePlaybackActiveRef.current = queuePlaybackActive;
  const [homeOpen, setHomeOpen] = useState(false);
  const [seriesOpen, setSeriesOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [duplicateGroups, setDuplicateGroups] = useState<DuplicateGroup[]>([]);
  const [duplicatesScanning, setDuplicatesScanning] = useState(false);
  const [duplicatesAllLibs, setDuplicatesAllLibs] = useState(false);
  const [readingLog, setReadingLog] = useState<ReadingLogEntry[]>(loadReadingLog);
  const [seriesUndoBatch, setSeriesUndoBatch] =
    useState<ReadStatusUndoBatch | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<string | null>(null);
  const [combinedFilter, setCombinedFilter] = useState<FolderFilterCriteria>({
    ...EMPTY_FOLDER_FILTER,
    tags: [],
  });
  const [savedFilters, setSavedFilters] = useState<SavedFolderFilter[]>(
    loadSavedFilters,
  );
  const [activeSavedFilterId, setActiveSavedFilterId] = useState<string | null>(
    null,
  );
  const [currentComicInfo, setCurrentComicInfo] = useState<ComicInfo | null>(
    null,
  );
  const [newFolderIdsByLibrary, setNewFolderIdsByLibrary] = useState<
    Record<string, string[]>
  >({});
  const [syncStatusByLibrary, setSyncStatusByLibrary] = useState<
    Record<string, LibrarySyncStatus>
  >({});
  const handleRescanRef = useRef<(libraryId: string) => Promise<void>>(
    async () => {},
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const folderHistoryRef = useRef<FolderHistoryState>(folderHistory);
  const folderRequestSeqRef = useRef(0);
  const bgFoldersSeqRef = useRef(0);
  const bgImagesSeqRef = useRef(0);
  const libraryRequestSeqRef = useRef(0);
  const watcherHasErrorRef = useRef(false);
  const lastFocusRescanAtRef = useRef(0);
  const appSettingsRef = useRef<AppSettings>(appSettings);
  appSettingsRef.current = appSettings;
  const selectedLibraryIdRef = useRef<string | null>(selectedLibraryId);
  const currentFolderIdRef = useRef<string | null>(currentFolderId);
  const foldersCountRef = useRef<number>(folders.length);
  const folderScrollMemoryRef = useRef<Map<string, number>>(new Map());
  const folderScrollKeyRef = useRef<string>("");
  const folderImagesCacheRef = useRef<FolderImagesLruCache>(
    new FolderImagesLruCache(DEFAULT_FOLDER_IMAGES_CACHE_CAPACITY),
  );
  const folderLoadTimerRef = useRef<number | null>(null);
  const imageScrollKeyRef = useRef<string>("");
  const lastViewedPageRef = useRef<{
    folderId: string;
    pageIndex: number;
  } | null>(null);
  const imageScrollToTokenRef = useRef(0);
  const [imageScrollToRequest, setImageScrollToRequest] = useState<{
    index: number;
    token: number;
  } | null>(null);
  const pendingProgressRef = useRef<{
    folderId: string;
    pageIndex: number;
    totalPages: number;
  } | null>(null);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressFirstPendingAtRef = useRef<number | null>(null);

  const lastViewerProgressRef = useRef<ReadingProgress | null>(null);
  const readingSessionRef = useRef<{
    folderId: string;
    folderName: string;
    seriesName: string;
    lastPageIndex: number;
    lastActivityAtMs: number;
    pendingPages: number;
    pendingChapters: number;
    pendingDurationMs: number;
    completedRecorded: boolean;
  } | null>(null);
  const readingLogFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const readingLogRef = useRef<ReadingLogEntry[]>(readingLog);
  readingLogRef.current = readingLog;

  const flushReadingLog = useCallback((syncReactState = false) => {
    if (readingLogFlushTimerRef.current !== null) {
      clearTimeout(readingLogFlushTimerRef.current);
      readingLogFlushTimerRef.current = null;
    }
    const session = readingSessionRef.current;
    if (
      !session ||
      (session.pendingPages === 0 &&
        session.pendingChapters === 0 &&
        session.pendingDurationMs === 0)
    ) {
      return;
    }
    const delta = {
      day: formatLocalDayKey(new Date()),
      folderId: session.folderId,
      folderName: session.folderName,
      seriesName: session.seriesName,
      pagesRead: session.pendingPages,
      chaptersCompleted: session.pendingChapters,
      durationMs: session.pendingDurationMs,
    };
    session.pendingPages = 0;
    session.pendingChapters = 0;
    session.pendingDurationMs = 0;

    const updated = saveReadingLog(
      appendReadingDelta(readingLogRef.current, delta),
    );
    readingLogRef.current = updated;
    if (syncReactState) {
      setReadingLog(updated);
    }
  }, []);

  const flushPendingProgress = useCallback((commitUiState = false) => {
    if (progressTimerRef.current !== null) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    progressFirstPendingAtRef.current = null;
    const latestUi = lastViewerProgressRef.current;
    if (commitUiState && latestUi) {
      lastViewerProgressRef.current = null;
      setProgressByFolder((prev) => {
        const existing = prev[latestUi.folderId];
        if (
          existing &&
          existing.lastPageIndex === latestUi.lastPageIndex &&
          existing.totalPages === latestUi.totalPages &&
          existing.completed === latestUi.completed
        ) {
          return prev;
        }
        return { ...prev, [latestUi.folderId]: latestUi };
      });
    }
    const pending = pendingProgressRef.current;
    if (!pending) {
      return;
    }
    pendingProgressRef.current = null;
    void updateReadingProgress(
      pending.folderId,
      pending.pageIndex,
      pending.totalPages,
    ).catch((err: unknown) => {
      setErrorMessage(
        `Impossible d'enregistrer la progression : ${String(err)}`,
      );
    });
  }, []);

  useEffect(
    () => () => {
      flushPendingProgress(false);
      flushReadingLog(false);
    },
    [flushPendingProgress, flushReadingLog],
  );

  // Flush pending reading progress immediately when the window/page is closing (SHI-91).
  useEffect(() => {
    const flushNow = () => {
      flushPendingProgress(false);
      flushReadingLog(false);
    };
    window.addEventListener("pagehide", flushNow);
    window.addEventListener("beforeunload", flushNow);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      window.removeEventListener("beforeunload", flushNow);
    };
  }, [flushPendingProgress, flushReadingLog]);

  useEffect(() => {
    if (!statusBanner) {
      return;
    }
    const timer = setTimeout(() => {
      setStatusBanner(null);
    }, STATUS_BANNER_AUTO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [statusBanner]);

  selectedLibraryIdRef.current = selectedLibraryId;
  currentFolderIdRef.current = currentFolderId;

  useEffect(() => {
    foldersCountRef.current = folders.length;
  }, [folders.length]);

  const commitFolderHistory = useCallback((next: FolderHistoryState) => {
    folderHistoryRef.current = next;
    setFolderHistory(next);
  }, []);

  const folderIndex = useMemo(() => buildFolderIndex(folders), [folders]);
  const folderIndexRef = useRef(folderIndex);
  folderIndexRef.current = folderIndex;

  const currentFolder = useMemo(
    () =>
      currentFolderId
        ? (folderIndex.byId.get(currentFolderId) ?? folderIndex.rootFolder)
        : folderIndex.rootFolder,
    [folderIndex, currentFolderId],
  );

  const breadcrumb = useMemo(
    () => getBreadcrumb(folderIndex, currentFolder?.id ?? null),
    [folderIndex, currentFolder],
  );

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const availableTags = useMemo(() => {
    const set = new Set<string>();
    for (const meta of Object.values(metadataByFolder)) {
      for (const tag of meta.tags) {
        set.add(tag);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "fr"));
  }, [metadataByFolder]);

  const sortContext = useMemo(
    () => ({ metadataByFolder, progressByFolder }),
    [metadataByFolder, progressByFolder],
  );

  const hasActiveGlobalFilter =
    favoritesOnly ||
    unreadOnly ||
    selectedTag !== null ||
    hasActiveFolderFilter(combinedFilter);

  const mosaicCoversByFolder = useMemo(
    () => buildSubfolderMosaicCovers(folders, metadataByFolder),
    [folders, metadataByFolder],
  );

  const visibleFolders = useMemo(() => {
    const isCombinedActive = hasActiveFolderFilter(combinedFilter);
    if (hasActiveGlobalFilter) {
      const normalizedQuery = normalizeSearchText(deferredSearchQuery);
      const tokens =
        normalizedQuery.length > 0
          ? normalizedQuery.split(/\s+/).filter(Boolean)
          : [];
      const base = isCombinedActive
        ? applyCombinedFolderFilter(
            folderIndex.allNonRoot,
            combinedFilter,
            progressByFolder,
            metadataByFolder,
          )
        : folderIndex.allNonRoot;
      const filtered = base.filter((f) => {
        if (favoritesOnly && !favoriteIds.has(f.id)) return false;
        if (selectedTag !== null) {
          const tags = metadataByFolder[f.id]?.tags ?? [];
          if (!tags.includes(selectedTag)) return false;
        }
        if (unreadOnly) {
          const status = getFolderReadingStatus(
            progressByFolder[f.id],
            f.imageCount,
          );
          if (status === "read") return false;
        }
        if (tokens.length === 0) return true;
        const hay = folderIndex.searchableById.get(f.id) ?? "";
        return tokens.every((token) => hay.includes(token));
      });
      return sortFolders(
        filtered,
        sortMode,
        sortDirection,
        folderIndex.naturalRankById,
        sortContext,
      );
    }
    return getVisibleFolders(
      folderIndex,
      currentFolder?.id ?? null,
      deferredSearchQuery,
      sortMode,
      sortDirection,
      sortContext,
    );
  }, [
    combinedFilter,
    hasActiveGlobalFilter,
    favoritesOnly,
    unreadOnly,
    selectedTag,
    favoriteIds,
    metadataByFolder,
    progressByFolder,
    folderIndex,
    currentFolder,
    deferredSearchQuery,
    sortMode,
    sortDirection,
    sortContext,
  ]);

  const folderScrollKey = `${selectedLibraryId ?? "none"}:${currentFolder?.id ?? "__root__"}:${sortMode}:${sortDirection}:${favoritesOnly ? 1 : 0}:${unreadOnly ? 1 : 0}:${selectedTag ?? ""}:${deferredSearchQuery.trim()}:${hasActiveFolderFilter(combinedFilter) ? 1 : 0}`;
  folderScrollKeyRef.current = folderScrollKey;

  const imageScrollKey = `img:${selectedLibraryId ?? "none"}:${currentFolder?.id ?? "__root__"}:${appSettings.gridDensity}`;
  imageScrollKeyRef.current = imageScrollKey;

  useEffect(() => {
    setImageScrollToRequest(null);
  }, [imageScrollKey]);

  useEffect(() => {
    let active = true;
    let cleanup: (() => void) | null = null;
    void subscribeFolderLoadProgressEvents((event) => {
      if (!active) return;
      setFolderLoadState((prev) => {
        if (!prev || prev.folderId !== event.folderId) {
          return prev;
        }
        return {
          ...prev,
          loaded: Math.min(event.loaded, event.total),
          total: event.total,
        };
      });
    }).then((unlisten) => {
      if (active) {
        cleanup = unlisten;
      } else {
        unlisten();
      }
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);

  // Apply background image dimension/GIF updates pushed after instant folder open (SHI-131)
  useEffect(() => {
    let active = true;
    let cleanup: (() => void) | null = null;
    void subscribeFolderImagesUpdatedEvents((event) => {
      if (!active || currentFolderIdRef.current !== event.folderId) return;
      if (event.updates.length === 0) return;
      const patchById = new Map(event.updates.map((u) => [u.id, u]));
      setImages((prev) => {
        let changed = false;
        const next = prev.map((img) => {
          const patch = patchById.get(img.id);
          if (!patch) return img;
          const nextWidth = patch.width ?? img.width;
          const nextHeight = patch.height ?? img.height;
          const nextGif =
            patch.isAnimatedGif !== null ? patch.isAnimatedGif : img.isAnimatedGif;
          if (
            nextWidth === img.width &&
            nextHeight === img.height &&
            nextGif === img.isAnimatedGif
          ) {
            return img;
          }
          changed = true;
          return {
            ...img,
            width: nextWidth,
            height: nextHeight,
            isAnimatedGif: nextGif,
          };
        });
        return changed ? next : prev;
      });
    }).then((unlisten) => {
      if (active) {
        cleanup = unlisten;
      } else {
        unlisten();
      }
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);

  const prevSelectedLibForScrollRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      prevSelectedLibForScrollRef.current !== null &&
      prevSelectedLibForScrollRef.current !== selectedLibraryId
    ) {
      folderScrollMemoryRef.current.clear();
      folderImagesCacheRef.current.clear();
    }
    prevSelectedLibForScrollRef.current = selectedLibraryId;
  }, [selectedLibraryId]);

  const handleFolderGridScroll = useCallback((top: number) => {
    recordScrollPosition(
      folderScrollMemoryRef.current,
      folderScrollKeyRef.current,
      top,
    );
  }, []);

  const initialFolderScrollTop = useMemo(
    () => readScrollPosition(folderScrollMemoryRef.current, folderScrollKey),
    [folderScrollKey],
  );

  const handleImageGridScroll = useCallback((top: number) => {
    recordScrollPosition(
      folderScrollMemoryRef.current,
      imageScrollKeyRef.current,
      top,
    );
  }, []);

  const initialImageScrollTop = useMemo(
    () => readScrollPosition(folderScrollMemoryRef.current, imageScrollKey),
    [imageScrollKey],
  );

  const favoritesInLibraryCount = useMemo(
    () => folders.reduce((acc, f) => acc + (favoriteIds.has(f.id) ? 1 : 0), 0),
    [folders, favoriteIds],
  );

  const validFolderIds = useMemo(
    () => new Set(folderIndex.byId.keys()),
    [folderIndex],
  );

  const canGoBack = useMemo(
    () => canGoBackFolderHistory(folderHistory, validFolderIds),
    [folderHistory, validFolderIds],
  );

  const canGoForward = useMemo(
    () => canGoForwardFolderHistory(folderHistory, validFolderIds),
    [folderHistory, validFolderIds],
  );

  const previousReadableChapter = useMemo(
    () => findAdjacentReadableFolder(folderIndex, currentFolder?.id ?? null, -1),
    [folderIndex, currentFolder],
  );

  const nextReadableChapter = useMemo(
    () => findAdjacentReadableFolder(folderIndex, currentFolder?.id ?? null, 1),
    [folderIndex, currentFolder],
  );

  const currentFolderProgress = currentFolder
    ? progressByFolder[currentFolder.id]
    : undefined;
  const currentFolderStatus = currentFolder
    ? getFolderReadingStatus(currentFolderProgress, images.length)
    : "unread";
  const currentResumeIndex = getResumePageIndex(
    currentFolderProgress,
    images.length,
  );

  const handleViewerPageChange = useCallback(
    (folderId: string, pageIndex: number, totalPages: number) => {
      if (!folderId || totalPages <= 0) {
        return;
      }
      // Defer React state update in App until viewer closes (or chapter changes) so
      // turning pages inside ImageViewer triggers zero App / sidebar / grid re-renders (SHI-52).
      // Preserve sticky `completed` status when re-opening a finished chapter (SHI-90).
      const wasCompleted = Boolean(
        progressByFolderRef.current[folderId]?.completed ||
          (lastViewerProgressRef.current?.folderId === folderId &&
            lastViewerProgressRef.current.completed),
      );
      const completed = wasCompleted || pageIndex + 1 >= totalPages;
      lastViewerProgressRef.current = {
        folderId,
        lastPageIndex: pageIndex,
        totalPages,
        completed,
        updatedAtMs: Date.now(),
      };

      const now = Date.now();
      pendingProgressRef.current = { folderId, pageIndex, totalPages };
      lastViewedPageRef.current = { folderId, pageIndex };

      // Bounded throttle/debounce (1.5s quiet, max 3s wait) so rapid page turning or
      // background refreshes can never postpone saving progress indefinitely (SHI-91).
      const PROGRESS_DEBOUNCE_MS = 1500;
      const PROGRESS_MAX_WAIT_MS = 3000;
      if (progressFirstPendingAtRef.current === null) {
        progressFirstPendingAtRef.current = now;
      }
      const elapsed = now - progressFirstPendingAtRef.current;
      const remainingMax = Math.max(0, PROGRESS_MAX_WAIT_MS - elapsed);
      const delay = Math.min(PROGRESS_DEBOUNCE_MS, remainingMax);
      if (progressTimerRef.current !== null) {
        clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = setTimeout(() => {
        flushPendingProgress(false);
      }, delay);

      // Deferred local reading log tracking (SHI-68): zero React re-renders during reading.
      const folder = folderIndexRef.current.byId.get(folderId);
      const folderName = folder?.name ?? "Chapitre";
      const parentFolder =
        folder?.parentId ? folderIndexRef.current.byId.get(folder.parentId) : null;
      const seriesName =
        parentFolder && parentFolder.parentId !== null
          ? parentFolder.name
          : folderName;

      const prevSession = readingSessionRef.current;
      if (!prevSession || prevSession.folderId !== folderId) {
        if (prevSession) {
          flushReadingLog(false);
        }
        readingSessionRef.current = {
          folderId,
          folderName,
          seriesName,
          lastPageIndex: pageIndex,
          lastActivityAtMs: now,
          pendingPages: 1,
          pendingChapters: completed ? 1 : 0,
          pendingDurationMs: 0,
          completedRecorded: completed,
        };
      } else {
        const deltaMs = Math.min(
          Math.max(0, now - prevSession.lastActivityAtMs),
          MAX_PAGE_DWELL_MS,
        );
        prevSession.lastActivityAtMs = now;
        prevSession.pendingDurationMs += deltaMs;
        if (pageIndex !== prevSession.lastPageIndex) {
          prevSession.pendingPages += 1;
          prevSession.lastPageIndex = pageIndex;
        }
        if (completed && !prevSession.completedRecorded) {
          prevSession.pendingChapters += 1;
          prevSession.completedRecorded = true;
        }
      }
      if (readingLogFlushTimerRef.current !== null) {
        clearTimeout(readingLogFlushTimerRef.current);
      }
      readingLogFlushTimerRef.current = setTimeout(() => {
        flushReadingLog(false);
      }, 2000);
    },
    [flushPendingProgress, flushReadingLog],
  );

  // Stable callback passed to ImageViewer so App re-renders during reading never
  // re-trigger ImageViewer's onPageChange effect or reset the save timer (SHI-91).
  const persistReadingQueue = useCallback((next: string[]) => {
    setReadingQueueState(next);
    void setReadingQueue(next).catch(() => {
      // Non-fatal: keep optimistic in-memory queue
    });
  }, []);

  const handleActiveViewerPageChange = useCallback(
    (pageIndex: number, totalPages: number) => {
      const fid = currentFolderIdRef.current;
      if (fid) {
        handleViewerPageChange(fid, pageIndex, totalPages);
        if (
          totalPages > 0 &&
          pageIndex >= totalPages - 1 &&
          readingQueueRef.current.includes(fid)
        ) {
          persistReadingQueue(removeFromQueue(readingQueueRef.current, fid));
        }
      }
    },
    [handleViewerPageChange, persistReadingQueue],
  );

  const closeViewer = useCallback(
    (options?: { skipScrollToStopped?: boolean }) => {
      flushPendingProgress(true);
      flushReadingLog(true);
      const activeFolderId = currentFolderIdRef.current;
      const stoppedPage =
        lastViewedPageRef.current &&
        lastViewedPageRef.current.folderId === activeFolderId
          ? lastViewedPageRef.current.pageIndex
          : viewerPageIndexRef.current;
      readingSessionRef.current = null;
      viewerSessionRef.current = null;
      setQueuePlaybackActive(false);
      setViewerPageIndex(null);
      void getWindowFullscreen().then((isFs) => {
        if (isFs) {
          void setWindowFullscreen(false);
        }
      });
      const currentImages = imagesRef.current;
      if (
        !options?.skipScrollToStopped &&
        stoppedPage !== null &&
        stoppedPage >= 0 &&
        currentImages.length > 0
      ) {
        const clamped = Math.min(currentImages.length - 1, stoppedPage);
        setImageScrollToRequest({
          index: clamped,
          token: ++imageScrollToTokenRef.current,
        });
        const stoppedImg = currentImages[clamped];
        if (stoppedImg) {
          setImageSelection({
            selectedIds: new Set<string>([stoppedImg.id]),
            anchorId: stoppedImg.id,
          });
        }
      }
    },
    [flushPendingProgress, flushReadingLog],
  );

  const handleCloseViewer = useCallback(() => {
    closeViewer();
  }, [closeViewer]);

  const handleToggleCurrentFolderRead = useCallback(async () => {
    if (!currentFolder || images.length === 0) {
      return;
    }
    flushPendingProgress();
    const markRead = currentFolderStatus !== "read";
    try {
      const updated = await setFolderReadStatus(
        currentFolder.id,
        images.length,
        markRead,
      );
      setProgressByFolder((prev) => {
        const next = { ...prev };
        if (updated) {
          next[currentFolder.id] = updated;
        } else {
          delete next[currentFolder.id];
        }
        return next;
      });
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  }, [currentFolder, currentFolderStatus, flushPendingProgress, images.length]);

  const recentlyOpenedIds = useMemo(
    () => getRecentlyOpenedFolderIds(recentlyOpenedMap),
    [recentlyOpenedMap],
  );

  const recordFolderOpened = useCallback((folder: FolderEntry) => {
    if (folder.parentId === null) return;
    setRecentlyOpenedMap((prev) =>
      saveRecentlyOpenedFolders(markFolderRecentlyOpened(prev, folder.id)),
    );
  }, []);

  const openChapterInViewer = useCallback(
    async (targetFolder: FolderEntry, startAtEnd = false) => {
      flushPendingProgress(true);
      flushReadingLog(true);
      const requestSeq = ++folderRequestSeqRef.current;
      void cancelPendingThumbs([]);
      setErrorMessage(null);
      chapterChangedInViewerRef.current = true;

      const applyChapterImages = (nextImages: ImageEntry[]) => {
        setCurrentFolderId(targetFolder.id);
        recordFolderOpened(targetFolder);
        commitFolderHistory(
          pushFolderHistory(folderHistoryRef.current, targetFolder.id),
        );
        setSearchQuery("");
        const trail = getBreadcrumb(folderIndex, targetFolder.id);
        setExpandedIds((prev) => {
          const next = new Set(prev);
          for (const item of trail) {
            next.add(item.id);
          }
          return next;
        });
        setImages(nextImages);
        if (nextImages.length > 0) {
          const targetIndex = startAtEnd
            ? nextImages.length - 1
            : getResumePageIndex(
                progressByFolder[targetFolder.id],
                nextImages.length,
              );
          setViewerPageIndex(targetIndex);
        } else {
          closeViewer({ skipScrollToStopped: true });
        }
      };

      // Instant switch when the next chapter's image list was already preloaded (SHI-156)
      const cached = folderImagesCacheRef.current.get(targetFolder.id);
      if (cached) {
        applyChapterImages(cached);
        void listFolderImages(targetFolder.id)
          .then((fresh) => {
            folderImagesCacheRef.current.set(targetFolder.id, fresh);
            if (
              requestSeq === folderRequestSeqRef.current &&
              !areImageListsEqual(cached, fresh)
            ) {
              setImages(fresh);
            }
          })
          .catch(() => {});
        return;
      }

      try {
        const nextImages = await listFolderImages(targetFolder.id);
        if (requestSeq !== folderRequestSeqRef.current) {
          return;
        }
        folderImagesCacheRef.current.set(targetFolder.id, nextImages);
        applyChapterImages(nextImages);
      } catch (err: unknown) {
        if (requestSeq !== folderRequestSeqRef.current) {
          return;
        }
        setErrorMessage(String(err));
        closeViewer({ skipScrollToStopped: true });
      }
    },
    [
      closeViewer,
      commitFolderHistory,
      flushPendingProgress,
      flushReadingLog,
      folderIndex,
      progressByFolder,
      recordFolderOpened,
    ],
  );

  const openFolderById = useCallback(
    async (
      folder: FolderEntry,
      indexOverride = folderIndex,
      options?: { recordHistory?: boolean },
    ) => {
      const requestSeq = ++folderRequestSeqRef.current;
      void cancelPendingThumbs([]);
      const previousFolderId = currentFolderIdRef.current;
      if (
        previousFolderId &&
        previousFolderId !== folder.id &&
        preserveTreeSelectionForFolderIdRef.current !== folder.id
      ) {
        let cursor = indexOverride.byId.get(previousFolderId) ?? null;
        let returningChildId: string | null = null;
        const visited = new Set<string>();
        while (cursor && !visited.has(cursor.id)) {
          visited.add(cursor.id);
          if (cursor.parentId === folder.id) {
            returningChildId = cursor.id;
            break;
          }
          cursor = cursor.parentId
            ? (indexOverride.byId.get(cursor.parentId) ?? null)
            : null;
        }
        pendingReturnSelectedFolderRef.current = returningChildId
          ? { parentFolderId: folder.id, childFolderId: returningChildId }
          : null;
      } else {
        pendingReturnSelectedFolderRef.current = null;
      }
      setErrorMessage(null);
      setCurrentFolderId(folder.id);
      recordFolderOpened(folder);
      setRecentFolderIds((prev) => [
        folder.id,
        ...prev.filter((id) => id !== folder.id),
      ].slice(0, 20));
      setNewFolderIdsByLibrary((prev) => {
        const list = prev[folder.libraryId];
        if (!list || !list.includes(folder.id)) return prev;
        return {
          ...prev,
          [folder.libraryId]: list.filter((id) => id !== folder.id),
        };
      });
      if (options?.recordHistory !== false) {
        commitFolderHistory(
          pushFolderHistory(folderHistoryRef.current, folder.id),
        );
      }
      if (viewerPageIndexRef.current !== null) {
        closeViewer({ skipScrollToStopped: true });
      }
      setSearchQuery("");

      if (folderLoadTimerRef.current !== null) {
        window.clearTimeout(folderLoadTimerRef.current);
        folderLoadTimerRef.current = null;
      }

      const trail = getBreadcrumb(indexOverride, folder.id);
      setExpandedIds((prev) => {
        const next = new Set(prev);
        for (const item of trail) {
          next.add(item.id);
        }
        return next;
      });

      if (folder.imageCount > 0) {
        const openStarted = performance.now();
        const cachedImages = folderImagesCacheRef.current.get(folder.id);
        if (cachedImages) {
          // Instant display from LRU cache without clearing or showing a spinner (SHI-132)
          setImages(cachedImages);
          setFolderLoadState(null);
          setLastFolderOpenMs(performance.now() - openStarted);
          setLastFolderOpenSource("cache");
        } else {
          setImages([]);
          // Defer spinner by 150ms so fast local/cached folder opens never flash a loader (SHI-132)
          folderLoadTimerRef.current = window.setTimeout(() => {
            if (requestSeq === folderRequestSeqRef.current) {
              setFolderLoadState({
                folderId: folder.id,
                folderName: folder.name,
                loaded: 0,
                total: folder.imageCount,
              });
            }
          }, 150);
        }

        try {
          const nextImages = await listFolderImages(folder.id);
          if (requestSeq !== folderRequestSeqRef.current) {
            return;
          }
          if (!cachedImages) {
            setLastFolderOpenMs(performance.now() - openStarted);
            setLastFolderOpenSource("ipc");
          }
          if (folderLoadTimerRef.current !== null) {
            window.clearTimeout(folderLoadTimerRef.current);
            folderLoadTimerRef.current = null;
          }
          folderImagesCacheRef.current.set(folder.id, nextImages);
          setImages((prev) =>
            areImageListsEqual(prev, nextImages) ? prev : nextImages,
          );
          setFolderLoadState(null);
        } catch (err: unknown) {
          if (requestSeq !== folderRequestSeqRef.current) {
            return;
          }
          if (folderLoadTimerRef.current !== null) {
            window.clearTimeout(folderLoadTimerRef.current);
            folderLoadTimerRef.current = null;
          }
          setFolderLoadState(null);
          setErrorMessage(String(err));
        }
      } else {
        setImages([]);
        setFolderLoadState(null);
      }
    },
    [closeViewer, commitFolderHistory, folderIndex, recordFolderOpened],
  );

  const handleHistoryBack = useCallback(() => {
    const transition = goBackFolderHistory(
      folderHistoryRef.current,
      validFolderIds,
    );
    if (!transition) {
      return;
    }
    const target = folderIndex.byId.get(transition.folderId);
    if (!target) {
      return;
    }
    commitFolderHistory(transition.state);
    void openFolderById(target, folderIndex, { recordHistory: false });
  }, [commitFolderHistory, folderIndex, openFolderById, validFolderIds]);

  const handleHistoryForward = useCallback(() => {
    const transition = goForwardFolderHistory(
      folderHistoryRef.current,
      validFolderIds,
    );
    if (!transition) {
      return;
    }
    const target = folderIndex.byId.get(transition.folderId);
    if (!target) {
      return;
    }
    commitFolderHistory(transition.state);
    void openFolderById(target, folderIndex, { recordHistory: false });
  }, [commitFolderHistory, folderIndex, openFolderById, validFolderIds]);

  const refreshLibraryKeepingLocation = useCallback(
    async (
      libraryId: string,
      options?: {
        followRenamed?: {
          oldId: string;
          parentId: string | null;
          finalName: string;
        };
      },
    ) => {
      const libSeq = ++libraryRequestSeqRef.current;
      const folderSeq = ++folderRequestSeqRef.current;

      const nextFolders = await listLibraryFolders(libraryId);
      if (libSeq !== libraryRequestSeqRef.current) {
        return;
      }

      const prevIndex = folderIndexRef.current;
      const nextIndex = buildFolderIndex(nextFolders);
      const activeFolderId = currentFolderIdRef.current;

      let resolvedFolder: FolderEntry | null = null;
      let remappedFromId: string | null = null;

      if (
        options?.followRenamed &&
        activeFolderId === options.followRenamed.oldId
      ) {
        const siblings = options.followRenamed.parentId
          ? (nextIndex.childrenByParent.get(options.followRenamed.parentId) ??
            [])
          : nextFolders.filter((f) => f.parentId === null);
        const match =
          siblings.find((f) => f.name === options.followRenamed!.finalName) ??
          null;
        if (match) {
          resolvedFolder = match;
          remappedFromId = options.followRenamed.oldId;
        }
      }

      if (!resolvedFolder && activeFolderId) {
        resolvedFolder = nextIndex.byId.get(activeFolderId) ?? null;
      }

      if (!resolvedFolder && activeFolderId) {
        let cursor = prevIndex.byId.get(activeFolderId)?.parentId ?? null;
        while (cursor) {
          const surviving = nextIndex.byId.get(cursor);
          if (surviving) {
            resolvedFolder = surviving;
            break;
          }
          cursor = prevIndex.byId.get(cursor)?.parentId ?? null;
        }
      }

      if (!resolvedFolder) {
        resolvedFolder = nextIndex.rootFolder ?? nextFolders[0] ?? null;
      }

      setFolders(nextFolders);

      if (resolvedFolder && resolvedFolder.id !== activeFolderId) {
        setCurrentFolderId(resolvedFolder.id);
        currentFolderIdRef.current = resolvedFolder.id;
        if (remappedFromId) {
          const prevHistory = folderHistoryRef.current;
          commitFolderHistory({
            entries: prevHistory.entries.map((id) =>
              id === remappedFromId ? resolvedFolder.id : id,
            ),
            index: prevHistory.index,
          });
        } else {
          if (viewerPageIndexRef.current !== null) {
            closeViewer({ skipScrollToStopped: true });
          }
          commitFolderHistory(
            pushFolderHistory(folderHistoryRef.current, resolvedFolder.id),
          );
        }
        setExpandedIds((prev) => {
          const next = new Set(prev);
          let cursor: FolderEntry | undefined = resolvedFolder;
          while (cursor) {
            next.add(cursor.id);
            cursor = cursor.parentId
              ? nextIndex.byId.get(cursor.parentId)
              : undefined;
          }
          return next;
        });
      } else if (!resolvedFolder) {
        setCurrentFolderId(null);
        currentFolderIdRef.current = null;
        if (viewerPageIndexRef.current !== null) {
          closeViewer({ skipScrollToStopped: true });
        }
      }

      if (resolvedFolder && resolvedFolder.imageCount > 0) {
        const nextImages = await listFolderImages(resolvedFolder.id);
        if (
          libSeq !== libraryRequestSeqRef.current ||
          folderSeq !== folderRequestSeqRef.current
        ) {
          return;
        }
        setImages(nextImages);
      } else {
        setImages([]);
      }
    },
    [closeViewer, commitFolderHistory],
  );

  const loadLibraryDetails = useCallback(
    async (libraryId: string) => {
      const libSeq = ++libraryRequestSeqRef.current;
      const folderSeq = ++folderRequestSeqRef.current;

      const nextFolders = await listLibraryFolders(libraryId);
      if (libSeq !== libraryRequestSeqRef.current) {
        return;
      }

      const nextIndex = buildFolderIndex(nextFolders);
      setFolders(nextFolders);
      setSearchQuery("");
      if (viewerPageIndexRef.current !== null) {
        closeViewer({ skipScrollToStopped: true });
      }

      const startFolder = nextIndex.rootFolder ?? nextFolders[0] ?? null;
      setCurrentFolderId(startFolder?.id ?? null);
      commitFolderHistory(createFolderHistory(startFolder?.id ?? null));
      setExpandedIds(startFolder ? new Set([startFolder.id]) : new Set());
      setImages([]);

      if (startFolder && startFolder.imageCount > 0) {
        const nextImages = await listFolderImages(startFolder.id);
        if (
          libSeq !== libraryRequestSeqRef.current ||
          folderSeq !== folderRequestSeqRef.current
        ) {
          return;
        }
        setImages(nextImages);
      }
    },
    [closeViewer, commitFolderHistory],
  );

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = appSettings.accent;

    if (appSettings.theme !== "system") {
      root.dataset.theme = appSettings.theme;
      return;
    }

    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      root.dataset.theme = "dark";
      return;
    }

    const mediaQuery = window.matchMedia("(prefers-color-scheme: light)");
    const applySystemTheme = () => {
      root.dataset.theme = mediaQuery.matches ? "light" : "dark";
    };
    applySystemTheme();

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", applySystemTheme);
      return () => mediaQuery.removeEventListener("change", applySystemTheme);
    }
    return undefined;
  }, [appSettings.accent, appSettings.theme]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      getAppInfo(),
      listLibraries(),
      listReadingProgress(),
      getAppSettings(),
      listFavoriteFolders(),
      getQuickCopyDestination(),
      listBookmarks(),
      listFolderMetadata(),
      listTagColors(),
      getReadingQueue(),
    ])
      .then(
        async ([
          appData,
          libs,
          savedProgress,
          savedSettings,
          savedFavorites,
          savedQuickCopyDest,
          savedBookmarks,
          savedMetadata,
          savedTagColors,
          savedReadingQueue,
        ]) => {
          if (!active) return;
          setInfo(appData);
          setLibraries(libs);
          setProgressByFolder(savedProgress);
          setAppSettings(savedSettings);
          setFavoriteIds(new Set(savedFavorites));
          setQuickCopyDestination(savedQuickCopyDest);
          setBookmarks(savedBookmarks);
          setMetadataByFolder(savedMetadata);
          setTagColors(savedTagColors);
          setReadingQueueState(savedReadingQueue);
          setSettingsLoaded(true);
          if (libs.length > 0) {
            setSelectedLibraryId(libs[0].id);
            await loadLibraryDetails(libs[0].id);
          }
        },
      )
      .catch((err: unknown) => {
        if (active) {
          setSettingsLoaded(true);
          setErrorMessage(String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [loadLibraryDetails]);

  const refreshMetadataState = useCallback(async () => {
    const [savedProgress, savedMetadata, savedFavorites, savedBookmarks] =
      await Promise.all([
        listReadingProgress(),
        listFolderMetadata(),
        listFavoriteFolders(),
        listBookmarks(),
      ]);
    setProgressByFolder(savedProgress);
    setMetadataByFolder(savedMetadata);
    setFavoriteIds(new Set(savedFavorites));
    setBookmarks(savedBookmarks);
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let queuedLibraryId: string | null = null;

    const runSoftRefresh = async (libraryId: string) => {
      if (!active) return;
      inFlight = true;
      try {
        const updatedLibs = await listLibraries();
        if (!active) return;
        setLibraries(updatedLibs);

        if (selectedLibraryIdRef.current !== libraryId) {
          return;
        }
        const foldersSeq = ++bgFoldersSeqRef.current;
        const nextFolders = await listLibraryFolders(libraryId);
        if (
          !active ||
          selectedLibraryIdRef.current !== libraryId ||
          foldersSeq !== bgFoldersSeqRef.current
        ) {
          return;
        }
        const prevIndex = folderIndexRef.current;
        const nextIndex = buildFolderIndex(nextFolders);
        setFolders(nextFolders);

        const activeFolderId = currentFolderIdRef.current;
        let resolvedFolder: FolderEntry | null = activeFolderId
          ? (nextIndex.byId.get(activeFolderId) ?? null)
          : null;

        // If the current folder vanished, walk up to the closest surviving ancestor
        // instead of jumping to the root and wiping navigation history (SHI-88).
        if (!resolvedFolder && activeFolderId) {
          let cursor = prevIndex.byId.get(activeFolderId);
          while (cursor?.parentId) {
            const candidate = nextIndex.byId.get(cursor.parentId);
            if (candidate) {
              resolvedFolder = candidate;
              break;
            }
            cursor = prevIndex.byId.get(cursor.parentId);
          }
        }
        if (!resolvedFolder) {
          resolvedFolder = nextIndex.rootFolder ?? nextFolders[0] ?? null;
        }

        if (resolvedFolder && resolvedFolder.id !== activeFolderId) {
          setCurrentFolderId(resolvedFolder.id);
          commitFolderHistory(
            pushFolderHistory(folderHistoryRef.current, resolvedFolder.id),
          );
          setExpandedIds((prev) => {
            const next = new Set(prev);
            let node: FolderEntry | undefined = resolvedFolder ?? undefined;
            while (node) {
              next.add(node.id);
              node = node.parentId ? nextIndex.byId.get(node.parentId) : undefined;
            }
            return next;
          });
        }

        if (resolvedFolder && resolvedFolder.imageCount > 0) {
          const imgSeq = ++bgImagesSeqRef.current;
          const nextImages = await listFolderImages(resolvedFolder.id);
          if (
            active &&
            imgSeq === bgImagesSeqRef.current &&
            currentFolderIdRef.current === resolvedFolder.id
          ) {
            const prevImages = imagesRef.current;
            if (!areImageListsEqual(prevImages, nextImages)) {
              const currentViewerIdx = viewerPageIndexRef.current;
              const currentImageId =
                currentViewerIdx !== null
                  ? prevImages[currentViewerIdx]?.id ?? null
                  : null;
              setImages(nextImages);
              if (currentViewerIdx !== null && currentImageId) {
                const realignedIdx = nextImages.findIndex(
                  (img) => img.id === currentImageId,
                );
                if (realignedIdx !== -1 && realignedIdx !== currentViewerIdx) {
                  setViewerPageIndex(realignedIdx);
                } else if (realignedIdx === -1 && nextImages.length > 0) {
                  setViewerPageIndex(
                    Math.min(currentViewerIdx, nextImages.length - 1),
                  );
                }
              }
            }
          }
        } else if (resolvedFolder && imagesRef.current.length > 0) {
          setImages([]);
        }
      } catch {
        // Non-fatal soft refresh error
      } finally {
        inFlight = false;
        if (active && queuedLibraryId) {
          const nextLib = queuedLibraryId;
          queuedLibraryId = null;
          void runSoftRefresh(nextLib);
        }
      }
    };

    const scheduleSoftRefresh = (libraryId: string) => {
      if (inFlight) {
        queuedLibraryId = libraryId;
        return;
      }
      if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer);
      }
      coalesceTimer = setTimeout(() => {
        coalesceTimer = null;
        void runSoftRefresh(libraryId);
      }, WATCHER_REFRESH_COALESCE_MS);
    };

    void subscribeLibraryChangedEvents((event) => {
      if (!active) return;
      if (event.addedFolderIds.length > 0) {
        setNewFolderIdsByLibrary((prev) => {
          const existing = prev[event.libraryId] ?? [];
          const merged = Array.from(
            new Set([...existing, ...event.addedFolderIds]),
          );
          return { ...prev, [event.libraryId]: merged };
        });
      }
      setSyncStatusByLibrary((prev) => ({
        ...prev,
        [event.libraryId]: {
          state: "watching",
          lastSyncMs: Date.now(),
          message: null,
        },
      }));
      if ((event.migratedMetadataCount ?? 0) > 0) {
        void refreshMetadataState().catch(() => {
          // Non-fatal metadata refresh error
        });
      }
      scheduleSoftRefresh(event.libraryId);
    }).then((unsub) => {
      if (active) {
        unsubscribe = unsub;
      } else {
        unsub();
      }
    });
    return () => {
      active = false;
      if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer);
      }
      unsubscribe?.();
    };
  }, [commitFolderHistory, refreshMetadataState]);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    void subscribeWatcherStatusEvents((status) => {
      if (!active) return;
      if (status.state === "error") {
        watcherHasErrorRef.current = true;
        if (status.message) {
          setStatusBanner(`Surveillance : ${status.message}`);
        }
      } else if (status.state === "watching") {
        watcherHasErrorRef.current = false;
      }
    }).then((unsub) => {
      if (active) {
        unsubscribe = unsub;
      } else {
        unsub();
      }
    });

    const onWindowFocus = () => {
      if (!active) return;
      const libId = selectedLibraryIdRef.current;
      if (!libId) return;
      if (!watcherHasErrorRef.current && appSettingsRef.current.watchLibraries) {
        return;
      }
      const now = Date.now();
      if (now - lastFocusRescanAtRef.current < FOCUS_RECOVERY_MIN_INTERVAL_MS) {
        return;
      }
      lastFocusRescanAtRef.current = now;
      void rescanLibrary(libId)
        .then(() => {
          watcherHasErrorRef.current = false;
        })
        .catch(() => {
          // Ignore transient focus recovery error
        });
    };

    window.addEventListener("focus", onWindowFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onWindowFocus);
      unsubscribe?.();
    };
  }, []);

  const applyExternalOpen = useCallback(
    async (event: ExternalOpenEvent) => {
      setErrorMessage(null);
      setHomeOpen(false);
      setTemporarySession(event.isTemporary ? event : null);
      try {
        const nextFolders = await listLibraryFolders(event.libraryId);
        const nextIndex = buildFolderIndex(nextFolders);
        setSelectedLibraryId(event.libraryId);
        setFolders(nextFolders);
        const targetFolder =
          nextIndex.byId.get(event.folderId) ??
          nextIndex.rootFolder ??
          nextFolders[0] ??
          null;
        if (targetFolder) {
          setCurrentFolderId(targetFolder.id);
        recordFolderOpened(targetFolder);
          commitFolderHistory(createFolderHistory(targetFolder.id));
          setExpandedIds(new Set([targetFolder.id]));
          const nextImages = await listFolderImages(targetFolder.id);
          setImages(nextImages);
          if (event.pageIndex !== null && nextImages.length > 0) {
            const clamped = Math.max(
              0,
              Math.min(event.pageIndex, nextImages.length - 1),
            );
            setViewerPageIndex(clamped);
          } else if (viewerPageIndexRef.current !== null) {
            closeViewer({ skipScrollToStopped: true });
          }
        }
        if (event.isTemporary) {
          setStatusBanner(
            `Session temporaire ouverte : « ${event.displayName} ».`,
          );
        }
      } catch (err: unknown) {
        setErrorMessage(
          `Impossible d'ouvrir la cible externe : ${String(err)}`,
        );
      }
    },
    [closeViewer, commitFolderHistory, recordFolderOpened],
  );

  const handlePromoteTemporarySession = useCallback(async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const summary = await promoteTemporarySession();
      setTemporarySession(null);
      if (summary) {
        const libs = await listLibraries();
        setLibraries(libs);
        setSelectedLibraryId(summary.library.id);
        await loadLibraryDetails(summary.library.id);
        setStatusBanner(
          `Bibliothèque « ${summary.library.name} » ajoutée de façon permanente.`,
        );
      }
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  }, [loadLibraryDetails]);

  const handleDismissTemporarySession = useCallback(async () => {
    setTemporarySession(null);
    if (viewerPageIndexRef.current !== null) {
      closeViewer({ skipScrollToStopped: true });
    }
    try {
      await dismissTemporarySession();
    } catch {
      // ignore cleanup error
    }
    const fallbackLib = libraries[0]?.id ?? null;
    setSelectedLibraryId(fallbackLib);
    if (fallbackLib) {
      await loadLibraryDetails(fallbackLib);
    } else {
      setFolders([]);
      setCurrentFolderId(null);
      setImages([]);
    }
  }, [closeViewer, libraries, loadLibraryDetails]);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    void takePendingExternalOpen().then((pending) => {
      if (active && pending) {
        void applyExternalOpen(pending);
      }
    });

    void subscribeExternalOpenEvents((event) => {
      if (active) {
        void applyExternalOpen(event);
      }
    }).then((unsub) => {
      if (active) {
        unsubscribe = unsub;
      } else {
        unsub();
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [applyExternalOpen]);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    void subscribeScanEvents({
      onProgress: (event) => {
        if (active) {
          setScanProgress(event);
          setSyncStatusByLibrary((prev) => ({
            ...prev,
            [event.libraryId]: {
              state: "syncing",
              lastSyncMs: prev[event.libraryId]?.lastSyncMs ?? null,
              message: null,
            },
          }));
        }
      },
      onDone: (event) => {
        if (!active) return;
        setScanProgress((prev) =>
          prev?.libraryId === event.libraryId ? null : prev,
        );
        setLastScanDurationMs(event.scanDurationMs);
        setSyncStatusByLibrary((prev) => ({
          ...prev,
          [event.libraryId]: {
            state: event.available ? "watching" : "error",
            lastSyncMs: Date.now(),
            message: event.available ? null : "Dossier racine indisponible",
          },
        }));
        if ((event.migratedMetadataCount ?? 0) > 0) {
          void refreshMetadataState().catch(() => {
            // Non-fatal metadata refresh error
          });
        }

        void listLibraries()
          .then(async (libs) => {
            if (!active) return;
            setLibraries(libs);

            const isSelected = selectedLibraryIdRef.current === event.libraryId;
            if (!isSelected) {
              return;
            }
            if (!event.changed && foldersCountRef.current > 0) {
              return;
            }

            // Softly refresh folders/images without resetting navigation history or closing the viewer
            const nextFolders = await listLibraryFolders(event.libraryId);
            if (!active || selectedLibraryIdRef.current !== event.libraryId) {
              return;
            }
            const nextIndex = buildFolderIndex(nextFolders);
            setFolders(nextFolders);

            const activeFolderId = currentFolderIdRef.current;
            const resolvedFolder =
              (activeFolderId ? nextIndex.byId.get(activeFolderId) : null) ??
              nextIndex.rootFolder ??
              nextFolders[0] ??
              null;

            if (!activeFolderId && resolvedFolder) {
              setCurrentFolderId(resolvedFolder.id);
              commitFolderHistory(createFolderHistory(resolvedFolder.id));
              setExpandedIds(new Set([resolvedFolder.id]));
            }

            if (resolvedFolder && resolvedFolder.imageCount > 0) {
              const imgSeq = ++bgImagesSeqRef.current;
              const nextImages = await listFolderImages(resolvedFolder.id);
              if (
                active &&
                imgSeq === bgImagesSeqRef.current &&
                !areImageListsEqual(imagesRef.current, nextImages)
              ) {
                setImages(nextImages);
              }
            }
          })
          .catch(() => {
            // Ignore transient background refresh errors
          });
      },
    }).then((unsub) => {
      if (active) {
        unsubscribe = unsub;
      } else {
        unsub();
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [commitFolderHistory, refreshMetadataState]);

  const handleToggleFavorite = useCallback((folder: FolderEntry) => {
    setFavoriteIds((prev) => {
      const next = new Set(prev);
      const nextValue = !next.has(folder.id);
      if (nextValue) {
        next.add(folder.id);
      } else {
        next.delete(folder.id);
      }
      void setFolderFavorite(folder.id, nextValue).catch((err: unknown) => {
        setErrorMessage(`Impossible de mettre à jour le favori : ${String(err)}`);
      });
      return next;
    });
  }, []);

  const handleToggleFavoritesOnly = useCallback(() => {
    setFavoritesOnly((prev) => !prev);
  }, []);

  const handleCopyFolder = useCallback((folder: FolderEntry) => {
    setClipboard({
      folderId: folder.id,
      folderName: folder.name,
      mode: "copy",
    });
    setStatusBanner(`« ${folder.name} » copié dans le presse-papiers.`);
  }, []);

  const handleCutFolder = useCallback((folder: FolderEntry) => {
    setClipboard({
      folderId: folder.id,
      folderName: folder.name,
      mode: "move",
    });
    setStatusBanner(`« ${folder.name} » coupé (prêt à déplacer).`);
  }, []);

  const handlePasteIntoFolder = useCallback(
    async (targetFolder: FolderEntry) => {
      if (!clipboard) return;
      setBusy(true);
      setErrorMessage(null);
      try {
        const res = await copyOrMoveFolder(
          clipboard.folderId,
          targetFolder.id,
          clipboard.mode,
          "rename",
        );
        if (clipboard.mode === "move") {
          setClipboard(null);
        }
        const [libs] = await Promise.all([
          listLibraries(),
          refreshMetadataState(),
        ]);
        setLibraries(libs);
        if (selectedLibraryIdRef.current) {
          await refreshLibraryKeepingLocation(selectedLibraryIdRef.current);
        }
        setStatusBanner(
          res.skipped
            ? `Opération ignorée pour « ${res.finalName} ».`
            : `${clipboard.mode === "move" ? "Déplacé" : "Copié"} : « ${res.finalName} » (${res.filesProcessed} fichiers).`,
        );
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [clipboard, refreshLibraryKeepingLocation, refreshMetadataState],
  );

  const isAnyModalOpen =
    settingsOpen ||
    paletteOpen ||
    shortcutsOpen ||
    bookmarksOpen ||
    readingQueueOpen ||
    renameTarget !== null ||
    trashTargets.length > 0 ||
    trashImageTargets.length > 0 ||
    quickCopyConflict !== null;

  useEffect(() => {
    if (viewerPageIndex !== null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (!isAnyModalOpen || paletteOpen) {
          event.preventDefault();
          setPaletteOpen((prev) => !prev);
        }
        return;
      }

      if (isAnyModalOpen) {
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
        if (currentFolder) {
          event.preventDefault();
          handleToggleFavorite(currentFolder);
        }
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (event.key === "F5") {
        event.preventDefault();
        if (selectedLibraryIdRef.current) {
          void handleRescanRef.current(selectedLibraryIdRef.current);
        }
        return;
      }

      if (event.key === "Escape" && searchQuery.length > 0) {
        event.preventDefault();
        setSearchQuery("");
        return;
      }

      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (inInput) return;

      if (event.key === "?" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
        if (currentFolder && currentFolder.parentId !== null) {
          event.preventDefault();
          handleCopyFolder(currentFolder);
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
        if (currentFolder && currentFolder.parentId !== null) {
          event.preventDefault();
          handleCutFolder(currentFolder);
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
        if (clipboard && currentFolder) {
          event.preventDefault();
          void handlePasteIntoFolder(currentFolder);
        }
        return;
      }

      if (event.key === "Backspace" && currentFolder?.parentId) {
        const parent = folderIndex.byId.get(currentFolder.parentId);
        if (parent) {
          event.preventDefault();
          void openFolderById(parent);
        }
      } else if (event.altKey && event.key.toLowerCase() === "h") {
        event.preventDefault();
        setHomeOpen((prev) => !prev);
      } else if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        handleHistoryBack();
      } else if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        handleHistoryForward();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    clipboard,
    currentFolder,
    folderIndex,
    handleCopyFolder,
    handleCutFolder,
    handleHistoryBack,
    handleHistoryForward,
    handlePasteIntoFolder,
    handleToggleFavorite,
    isAnyModalOpen,
    openFolderById,
    paletteOpen,
    searchQuery,
    viewerPageIndex,
  ]);

  useEffect(() => {
    const blockBrowserHistoryButtons = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) {
        event.preventDefault();
      }
    };

    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        if (viewerPageIndex !== null) {
          handleCloseViewer();
        } else {
          handleHistoryBack();
        }
      } else if (event.button === 4) {
        event.preventDefault();
        if (viewerPageIndex === null) {
          handleHistoryForward();
        }
      }
    };

    const onBrowserNavKey = (event: KeyboardEvent) => {
      if (event.key === "BrowserBack") {
        event.preventDefault();
        if (viewerPageIndex !== null) {
          handleCloseViewer();
        } else {
          handleHistoryBack();
        }
      } else if (event.key === "BrowserForward") {
        event.preventDefault();
        if (viewerPageIndex === null) {
          handleHistoryForward();
        }
      }
    };

    window.addEventListener("mousedown", blockBrowserHistoryButtons);
    window.addEventListener("auxclick", blockBrowserHistoryButtons);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("keydown", onBrowserNavKey);
    return () => {
      window.removeEventListener("mousedown", blockBrowserHistoryButtons);
      window.removeEventListener("auxclick", blockBrowserHistoryButtons);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("keydown", onBrowserNavKey);
    };
  }, [
    handleCloseViewer,
    handleHistoryBack,
    handleHistoryForward,
    viewerPageIndex,
  ]);

  const handleSelectLibrary = useCallback(
    async (libraryId: string) => {
      setErrorMessage(null);
      setSelectedLibraryId(libraryId);
      try {
        await loadLibraryDetails(libraryId);
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [loadLibraryDetails],
  );

  const handleToggleExpand = useCallback((folderId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  }, []);

  const handleOpenFolder = useCallback(
    (folder: FolderEntry) => {
      void openFolderById(folder);
    },
    [openFolderById],
  );

  const visibleFolderIds = useMemo(
    () => visibleFolders.map((f) => f.id),
    [visibleFolders],
  );
  const visibleFolderIdsRef = useRef<string[]>([]);
  visibleFolderIdsRef.current = visibleFolderIds;

  const visibleTreeFolderIds = useMemo(
    () => collectVisibleTreeFolderIds(folderIndex, expandedIds),
    [expandedIds, folderIndex],
  );

  useEffect(() => {
    setFolderSelection((prev) => pruneFolderSelection(prev, validFolderIds));
  }, [validFolderIds]);

  const visibleImageIds = useMemo(() => images.map((img) => img.id), [images]);
  const validImageIds = useMemo(
    () => new Set<string>(visibleImageIds),
    [visibleImageIds],
  );

  useEffect(() => {
    setImageSelection((prev) => pruneFolderSelection(prev, validImageIds));
  }, [validImageIds]);

  const handleSelectFolderCard = useCallback(
    (folder: FolderEntry, event: React.MouseEvent<HTMLButtonElement>) => {
      setImageSelection((prev) =>
        prev.selectedIds.size === 0 && prev.anchorId === null
          ? prev
          : createEmptyFolderSelection(),
      );
      setFolderSelection((prev) =>
        applyFolderSelectionClick(prev, visibleFolderIds, folder.id, {
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        }),
      );
    },
    [visibleFolderIds],
  );

  const handleSelectImageCard = useCallback(
    (image: ImageEntry, event: React.MouseEvent<HTMLButtonElement>) => {
      setFolderSelection((prev) =>
        prev.selectedIds.size === 0 && prev.anchorId === null
          ? prev
          : createEmptyFolderSelection(),
      );
      setImageSelection((prev) =>
        applyFolderSelectionClick(prev, visibleImageIds, image.id, {
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        }),
      );
    },
    [visibleImageIds],
  );

  const handleClearImageSelection = useCallback(() => {
    setImageSelection((prev) =>
      prev.selectedIds.size === 0 && prev.anchorId === null
        ? prev
        : createEmptyFolderSelection(),
    );
  }, []);

  const canTrashCurrentImages = Boolean(
    currentFolder &&
      !isArchiveFolderName(currentFolder.name) &&
      !temporarySession,
  );

  const handleRequestTrashImages = useCallback(
    (clickedImage: ImageEntry) => {
      if (!canTrashCurrentImages) return;
      if (
        imageSelection.selectedIds.has(clickedImage.id) &&
        imageSelection.selectedIds.size > 1
      ) {
        const selected = images.filter((img) =>
          imageSelection.selectedIds.has(img.id),
        );
        if (selected.length > 0) {
          setTrashImageTargets(selected);
          return;
        }
      }
      setTrashImageTargets([clickedImage]);
    },
    [canTrashCurrentImages, imageSelection.selectedIds, images],
  );

  const handleConfirmTrashImages = useCallback(async () => {
    if (trashImageTargets.length === 0) return;
    const targets = trashImageTargets;
    setTrashImageTargets([]);
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await trashImages(targets.map((img) => img.id));
      setImageSelection(createEmptyFolderSelection());
      const libs = await listLibraries();
      setLibraries(libs);
      if (selectedLibraryIdRef.current) {
        await refreshLibraryKeepingLocation(selectedLibraryIdRef.current);
      }
      setStatusBanner(
        res.filesProcessed > 1
          ? `${res.filesProcessed} images envoyées à la corbeille Windows.`
          : `« ${res.finalName} » envoyée à la corbeille Windows.`,
      );
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  }, [refreshLibraryKeepingLocation, trashImageTargets]);

  const preserveTreeSelectionForFolderIdRef = useRef<string | null>(null);
  const pendingReturnSelectedFolderRef = useRef<{
    parentFolderId: string;
    childFolderId: string;
  } | null>(null);
  const chapterChangedInViewerRef = useRef(false);
  const folderScrollToTokenRef = useRef(0);
  const [folderScrollToRequest, setFolderScrollToRequest] = useState<{
    index: number;
    token: number;
  } | null>(null);

  const prevSelectionContextRef = useRef<{
    currentFolderId: string | null;
    deferredSearchQuery: string;
    favoritesOnly: boolean;
    unreadOnly: boolean;
    selectedTag: string | null;
    combinedFilter: FolderFilterCriteria;
  } | null>(null);

  // Clear folder & image selections whenever the user navigates to another folder
  // or changes search/filter criteria so Delete can never target invisible items (SHI-113).
  // When returning from a chapter/subfolder to its parent, keep that chapter selected (SHI-128).
  useEffect(() => {
    const prevContext = prevSelectionContextRef.current;
    prevSelectionContextRef.current = {
      currentFolderId,
      deferredSearchQuery,
      favoritesOnly,
      unreadOnly,
      selectedTag,
      combinedFilter,
    };

    // Initial mount or initial library hydration (null -> root folder): never wipe
    // a selection the user may have already made before this passive effect flushed.
    if (
      prevContext === null ||
      (prevContext.currentFolderId === null &&
        currentFolderId !== null &&
        prevContext.deferredSearchQuery === deferredSearchQuery &&
        prevContext.favoritesOnly === favoritesOnly &&
        prevContext.unreadOnly === unreadOnly &&
        prevContext.selectedTag === selectedTag &&
        prevContext.combinedFilter === combinedFilter)
    ) {
      return;
    }

    const preservedId = preserveTreeSelectionForFolderIdRef.current;
    preserveTreeSelectionForFolderIdRef.current = null;
    const pendingReturn = pendingReturnSelectedFolderRef.current;
    pendingReturnSelectedFolderRef.current = null;
    const chapterChangedInViewer = chapterChangedInViewerRef.current;

    let restoredChildIndex = -1;
    if (
      pendingReturn !== null &&
      pendingReturn.parentFolderId === currentFolderId
    ) {
      restoredChildIndex = visibleFolderIdsRef.current.indexOf(
        pendingReturn.childFolderId,
      );
      if (restoredChildIndex >= 0) {
        chapterChangedInViewerRef.current = false;
      }
    }

    setFolderSelection((prev) => {
      if (
        preservedId !== null &&
        preservedId === currentFolderId &&
        prev.selectedIds.has(preservedId)
      ) {
        return prev;
      }
      if (pendingReturn !== null && restoredChildIndex >= 0) {
        return {
          selectedIds: new Set<string>([pendingReturn.childFolderId]),
          anchorId: pendingReturn.childFolderId,
        };
      }
      return prev.selectedIds.size === 0 && prev.anchorId === null
        ? prev
        : createEmptyFolderSelection();
    });

    if (
      restoredChildIndex >= 0 &&
      (chapterChangedInViewer ||
        !folderScrollMemoryRef.current.has(folderScrollKeyRef.current))
    ) {
      setFolderScrollToRequest({
        index: restoredChildIndex,
        token: ++folderScrollToTokenRef.current,
      });
    }

    setImageSelection((prev) =>
      prev.selectedIds.size === 0 && prev.anchorId === null
        ? prev
        : createEmptyFolderSelection(),
    );
  }, [
    currentFolderId,
    deferredSearchQuery,
    favoritesOnly,
    unreadOnly,
    selectedTag,
    combinedFilter,
  ]);

  const handleClearFolderSelection = useCallback(() => {
    setFolderSelection((prev) =>
      prev.selectedIds.size === 0 && prev.anchorId === null
        ? prev
        : createEmptyFolderSelection(),
    );
  }, []);

  const handleFolderContextMenu = useCallback(
    (folder: FolderEntry, event: React.MouseEvent<HTMLButtonElement>) => {
      setFolderSelection((prev) => {
        if (prev.selectedIds.has(folder.id) && prev.selectedIds.size > 1) {
          return prev;
        }
        return {
          selectedIds: new Set<string>([folder.id]),
          anchorId: folder.id,
        };
      });
      setContextMenu({ folder, x: event.clientX, y: event.clientY });
    },
    [],
  );

  const handleRequestTrashFromMenu = useCallback(
    (clickedFolder: FolderEntry) => {
      if (
        folderSelection.selectedIds.has(clickedFolder.id) &&
        folderSelection.selectedIds.size > 1
      ) {
        const targets: FolderEntry[] = [];
        for (const id of folderSelection.selectedIds) {
          const entry = folderIndex.byId.get(id);
          if (entry && entry.parentId !== null) {
            targets.push(entry);
          }
        }
        if (targets.length > 0) {
          setTrashTargets(targets);
          return;
        }
      }
      if (clickedFolder.parentId !== null) {
        setTrashTargets([clickedFolder]);
      }
    },
    [folderIndex, folderSelection.selectedIds],
  );

  const handleConfirmRename = useCallback(
    async (newName: string) => {
      if (!renameTarget) return;
      const target = renameTarget;
      setRenameTarget(null);
      setBusy(true);
      setErrorMessage(null);
      try {
        const res = await renameFolder(target.id, newName);
        if (selectedLibraryIdRef.current) {
          await refreshLibraryKeepingLocation(selectedLibraryIdRef.current, {
            followRenamed: {
              oldId: target.id,
              parentId: target.parentId,
              finalName: res.finalName,
            },
          });
        }
        await refreshMetadataState();
        setStatusBanner(`Dossier renommé en « ${res.finalName} ».`);
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [refreshLibraryKeepingLocation, refreshMetadataState, renameTarget],
  );

  const handleConfirmTrash = useCallback(async () => {
    if (trashTargets.length === 0) return;
    const targets = trashTargets;
    setTrashTargets([]);
    setBusy(true);
    setErrorMessage(null);
    try {
      let totalFiles = 0;
      let lastFinalName = targets[0].name;
      for (const target of targets) {
        const res = await trashFolder(target.id);
        totalFiles += res.filesProcessed;
        lastFinalName = res.finalName;
        if (clipboard?.folderId === target.id) {
          setClipboard(null);
        }
      }
      setFolderSelection(createEmptyFolderSelection());
      const libs = await listLibraries();
      setLibraries(libs);
      if (selectedLibraryIdRef.current) {
        await refreshLibraryKeepingLocation(selectedLibraryIdRef.current);
      }
      setStatusBanner(
        targets.length > 1
          ? `${targets.length} dossiers déplacés vers la corbeille (${totalFiles} fichiers).`
          : `« ${lastFinalName} » déplacé vers la corbeille (${totalFiles} fichiers).`,
      );
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  }, [clipboard, refreshLibraryKeepingLocation, trashTargets]);

  useEffect(() => {
    const onSelectionKeyDown = (event: KeyboardEvent) => {
      if (
        viewerPageIndex !== null ||
        isAnyModalOpen ||
        homeOpen ||
        seriesOpen ||
        statsOpen ||
        duplicatesOpen
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        if (
          visibleImageIds.length > 0 &&
          (visibleFolderIds.length === 0 || imageSelection.selectedIds.size > 0)
        ) {
          event.preventDefault();
          setFolderSelection(createEmptyFolderSelection());
          setImageSelection(selectAllFolders(visibleImageIds));
        } else if (visibleFolderIds.length > 0) {
          event.preventDefault();
          setImageSelection(createEmptyFolderSelection());
          setFolderSelection(selectAllFolders(visibleFolderIds));
        }
        return;
      }
      if (quickLook !== null) {
        return;
      }
      if (
        event.key === " " &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        if (imageSelection.selectedIds.size > 0 && images.length > 0) {
          const anchor =
            imageSelection.anchorId &&
            imageSelection.selectedIds.has(imageSelection.anchorId)
              ? imageSelection.anchorId
              : Array.from(imageSelection.selectedIds)[0];
          const idx = images.findIndex((img) => img.id === anchor);
          if (idx !== -1) {
            event.preventDefault();
            setQuickLook({ kind: "image", index: idx });
            return;
          }
        }
        if (folderSelection.selectedIds.size > 0 && visibleFolders.length > 0) {
          const anchor =
            folderSelection.anchorId &&
            folderSelection.selectedIds.has(folderSelection.anchorId)
              ? folderSelection.anchorId
              : Array.from(folderSelection.selectedIds)[0];
          const idx = visibleFolders.findIndex((f) => f.id === anchor);
          if (idx !== -1) {
            event.preventDefault();
            setQuickLook({ kind: "folder", index: idx });
            return;
          }
        }
      }
      if (event.key === "Escape") {
        if (
          folderSelection.selectedIds.size > 0 ||
          imageSelection.selectedIds.size > 0
        ) {
          event.preventDefault();
          setFolderSelection(createEmptyFolderSelection());
          setImageSelection(createEmptyFolderSelection());
        }
        return;
      }
      if (event.key === "Enter" && imageSelection.selectedIds.size === 1) {
        const [onlyId] = Array.from(imageSelection.selectedIds);
        const idx = images.findIndex((img) => img.id === onlyId);
        if (idx !== -1) {
          event.preventDefault();
          setViewerPageIndex(idx);
        }
        return;
      }
      if (event.key === "Delete") {
        if (imageSelection.selectedIds.size > 0 && canTrashCurrentImages) {
          const targets = images.filter((img) =>
            imageSelection.selectedIds.has(img.id),
          );
          if (targets.length > 0) {
            event.preventDefault();
            setTrashImageTargets(targets);
          }
          return;
        }
        if (folderSelection.selectedIds.size > 0) {
          const allowedVisibleIds = new Set<string>([
            ...visibleFolderIds,
            ...visibleTreeFolderIds,
          ]);
          const targets: FolderEntry[] = [];
          for (const id of folderSelection.selectedIds) {
            if (!allowedVisibleIds.has(id)) {
              continue;
            }
            const entry = folderIndex.byId.get(id);
            if (entry && entry.parentId !== null) {
              targets.push(entry);
            }
          }
          if (targets.length > 0) {
            event.preventDefault();
            setTrashTargets(targets);
          }
        }
      }
    };
    window.addEventListener("keydown", onSelectionKeyDown);
    return () => window.removeEventListener("keydown", onSelectionKeyDown);
  }, [
    canTrashCurrentImages,
    duplicatesOpen,
    folderSelection.anchorId,
    folderSelection.selectedIds,
    homeOpen,
    imageSelection.anchorId,
    imageSelection.selectedIds,
    images,
    isAnyModalOpen,
    quickLook,
    seriesOpen,
    statsOpen,
    visibleFolders,
    viewerPageIndex,
    visibleFolderIds,
    visibleImageIds,
    visibleTreeFolderIds,
    folderIndex,
  ]);

  const handleExportFolder = useCallback(async (folder: FolderEntry) => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await exportFolderViaDialog(folder.id, "copy", "rename");
      if (res) {
        setStatusBanner(
          `« ${res.finalName} » copié vers le dossier externe (${res.filesProcessed} fichiers).`,
        );
      }
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  // Silent non-blocking update check on startup when enabled in settings
  useEffect(() => {
    if (!settingsLoaded || !appSettings.autoCheckUpdates) {
      return;
    }
    let active = true;
    void checkForUpdate()
      .then((res) => {
        if (active && res.updateAvailable) {
          setAvailableUpdate(res);
        }
      })
      .catch(() => {
        // Non-blocking: ignore offline/network errors on startup
      });
    return () => {
      active = false;
    };
  }, [appSettings.autoCheckUpdates, settingsLoaded]);

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
    void getThumbnailCacheStats()
      .then((stats) => setCacheStats(stats))
      .catch(() => {
        // Ignore stats error
      });
  }, []);

  const handleUpdateSettings = useCallback((next: AppSettings) => {
    setAppSettings(next);
    void updateAppSettings(next)
      .then((saved) => {
        setAppSettings(saved);
      })
      .catch((err: unknown) => {
        setErrorMessage(`Impossible d'enregistrer les paramètres : ${String(err)}`);
      });
  }, []);

  const handleFolderViewModeChange = useCallback(
    (mode: FolderViewMode) => {
      handleUpdateSettings({ ...appSettings, folderViewMode: mode });
    },
    [appSettings, handleUpdateSettings],
  );

  // Cache cross-library folder index for Command Palette so reopening Ctrl+K does not
  // re-fetch and re-serialize every library when library counts have not changed (SHI-53).
  const paletteCacheKeyRef = useRef<string>("");
  useEffect(() => {
    if (!paletteOpen) return;
    const nextKey = libraries
      .map((l) => `${l.id}:${l.folderCount}:${l.imageCount}:${l.name}`)
      .join("|");
    if (paletteCacheKeyRef.current === nextKey && globalFolders.length > 0) {
      return;
    }
    let active = true;
    void Promise.all(
      libraries.map(async (lib) => {
        const libFolders = await listLibraryFolders(lib.id);
        return libFolders
          .filter((f) => f.parentId !== null)
          .map<GlobalFolderItem>((f) => ({
            folderId: f.id,
            folderName: f.name,
            relativePath: f.relativePath,
            libraryId: lib.id,
            libraryName: lib.name,
            imageCount: f.imageCount,
            subfolderCount: f.subfolderCount,
            normName: normalizeForSearch(f.name),
            normPath: normalizeForSearch(f.relativePath),
          }));
      }),
    )
      .then((chunks) => {
        if (active) {
          paletteCacheKeyRef.current = nextKey;
          setGlobalFolders(chunks.flat());
        }
      })
      .catch(() => {
        // Ignore transient palette load errors
      });
    return () => {
      active = false;
    };
  }, [globalFolders.length, libraries, paletteOpen]);

  const navigateToGlobalFolder = useCallback(
    async (
      libraryId: string,
      folderId: string,
      openAtPageIndex?: number,
    ) => {
      let targetFolders = folders;
      if (libraryId !== selectedLibraryIdRef.current) {
        setSelectedLibraryId(libraryId);
        targetFolders = await listLibraryFolders(libraryId);
        setFolders(targetFolders);
      }
      const nextIndex = buildFolderIndex(targetFolders);
      const target = nextIndex.byId.get(folderId);
      if (!target) return;
      await openFolderById(target, nextIndex);
      if (openAtPageIndex !== undefined && target.imageCount > 0) {
        setViewerPageIndex(
          Math.max(0, Math.min(openAtPageIndex, target.imageCount - 1)),
        );
      }
    },
    [folders, openFolderById],
  );

  const handleSelectGlobalFolder = useCallback(
    (item: GlobalFolderItem) => {
      setFavoritesOnly(false);
      void navigateToGlobalFolder(item.libraryId, item.folderId);
    },
    [navigateToGlobalFolder],
  );

  const handleSelectGlobalImage = useCallback(
    (hit: ImageSearchHit) => {
      setFavoritesOnly(false);
      void navigateToGlobalFolder(hit.libraryId, hit.folderId, hit.pageIndex);
    },
    [navigateToGlobalFolder],
  );

  const currentFolderBookmarks = useMemo(
    () =>
      currentFolder
        ? bookmarks.filter((b) => b.folderId === currentFolder.id)
        : [],
    [bookmarks, currentFolder],
  );

  const currentBookmarkedPageIndices = useMemo(
    () => new Set(currentFolderBookmarks.map((b) => b.pageIndex)),
    [currentFolderBookmarks],
  );

  const handleToggleBookmark = useCallback(
    async (pageIndex: number, image: ImageEntry) => {
      if (!currentFolder) return;
      const existing = bookmarks.find(
        (b) => b.folderId === currentFolder.id && b.pageIndex === pageIndex,
      );
      try {
        if (existing) {
          await removeBookmark(currentFolder.id, pageIndex);
          setBookmarks((prev) =>
            prev.filter(
              (b) =>
                !(b.folderId === currentFolder.id && b.pageIndex === pageIndex),
            ),
          );
          setStatusBanner(`Marque-page retiré (page ${pageIndex + 1}).`);
        } else {
          const created = await upsertBookmark({
            folderId: currentFolder.id,
            pageIndex,
            imageId: image.id,
            folderName: currentFolder.name,
            libraryId: currentFolder.libraryId,
            createdAtMs: Date.now(),
          });
          setBookmarks((prev) => [
            created,
            ...prev.filter(
              (b) =>
                !(b.folderId === created.folderId && b.pageIndex === created.pageIndex),
            ),
          ]);
          setStatusBanner(`Page ${pageIndex + 1} ajoutée aux marque-pages.`);
        }
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [bookmarks, currentFolder],
  );

  const handleUpdateBookmarkNote = useCallback(
    async (pageIndex: number, image: ImageEntry, note: string) => {
      if (!currentFolder) return;
      const existing = bookmarks.find(
        (b) => b.folderId === currentFolder.id && b.pageIndex === pageIndex,
      );
      try {
        const saved = await upsertBookmark({
          folderId: currentFolder.id,
          pageIndex,
          imageId: image.id,
          folderName: currentFolder.name,
          libraryId: currentFolder.libraryId,
          note: note.trim() || undefined,
          createdAtMs: existing?.createdAtMs ?? Date.now(),
        });
        setBookmarks((prev) =>
          prev.map((b) =>
            b.folderId === saved.folderId && b.pageIndex === saved.pageIndex
              ? saved
              : b,
          ),
        );
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [bookmarks, currentFolder],
  );

  const handleRemoveBookmark = useCallback(
    async (folderId: string, pageIndex: number) => {
      try {
        await removeBookmark(folderId, pageIndex);
        setBookmarks((prev) =>
          prev.filter(
            (b) => !(b.folderId === folderId && b.pageIndex === pageIndex),
          ),
        );
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [],
  );

  const handleOpenBookmark = useCallback(
    (bookmark: PageBookmark) => {
      setBookmarksOpen(false);
      setFavoritesOnly(false);
      void navigateToGlobalFolder(
        bookmark.libraryId,
        bookmark.folderId,
        bookmark.pageIndex,
      );
    },
    [navigateToGlobalFolder],
  );

  const handleSetCurrentFolderRating = useCallback(
    async (rating: number | null) => {
      if (!currentFolder) return;
      try {
        const updated = await setFolderRating(currentFolder.id, rating);
        setMetadataByFolder((prev) => ({
          ...prev,
          [currentFolder.id]: updated,
        }));
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [currentFolder],
  );

  const handleAddCurrentFolderTag = useCallback(
    async (tag: string, color: TagColorKey) => {
      if (!currentFolder) return;
      const existingTags = metadataByFolder[currentFolder.id]?.tags ?? [];
      const nextTags = Array.from(new Set([...existingTags, tag]));
      try {
        const [updatedMeta, updatedColors] = await Promise.all([
          setFolderTags(currentFolder.id, nextTags),
          setTagColor(tag, color),
        ]);
        setMetadataByFolder((prev) => ({
          ...prev,
          [currentFolder.id]: updatedMeta,
        }));
        setTagColors(updatedColors);
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [currentFolder, metadataByFolder],
  );

  const handleRemoveCurrentFolderTag = useCallback(
    async (tag: string) => {
      if (!currentFolder) return;
      const existingTags = metadataByFolder[currentFolder.id]?.tags ?? [];
      const nextTags = existingTags.filter((t) => t !== tag);
      try {
        const updatedMeta = await setFolderTags(currentFolder.id, nextTags);
        setMetadataByFolder((prev) => ({
          ...prev,
          [currentFolder.id]: updatedMeta,
        }));
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [currentFolder, metadataByFolder],
  );

  const homeDashboard = useMemo(
    () =>
      homeOpen
        ? buildHomeDashboard(
            folders,
            progressByFolder,
            12,
            folderIndex.childrenByParent,
          )
        : EMPTY_HOME_DASHBOARD,
    [homeOpen, folders, progressByFolder, folderIndex.childrenByParent],
  );

  const handleResumeFromHome = useCallback(
    (folder: FolderEntry, pageIndex: number) => {
      setHomeOpen(false);
      setFavoritesOnly(false);
      void navigateToGlobalFolder(folder.libraryId, folder.id, pageIndex);
    },
    [navigateToGlobalFolder],
  );

  const handleOpenFolderFromHome = useCallback(
    (folder: FolderEntry) => {
      setHomeOpen(false);
      setFavoritesOnly(false);
      void openFolderById(folder);
    },
    [openFolderById],
  );

  const handleOpenFilteredRandomFolder = useCallback(() => {
    const candidates =
      visibleFolders.length > 0 ? visibleFolders : folderIndex.allNonRoot;
    const chosen = pickRandomFolder(candidates, currentFolder?.id ?? null);
    if (!chosen) return;
    setFavoritesOnly(false);
    setUnreadOnly(false);
    setSelectedTag(null);
    void openFolderById(chosen);
    setStatusBanner(`Dossier aléatoire ouvert : « ${chosen.name} ».`);
  }, [currentFolder, folderIndex.allNonRoot, openFolderById, visibleFolders]);

  const mostRecentProgress = useMemo(() => {
    let best: ReadingProgress | null = null;
    for (const entry of Object.values(progressByFolder)) {
      if (!best || entry.updatedAtMs > best.updatedAtMs) {
        best = entry;
      }
    }
    return best;
  }, [progressByFolder]);

  const handleResumeLastReading = useCallback(() => {
    if (!mostRecentProgress) return;
    const match = globalFolders.find(
      (f) => f.folderId === mostRecentProgress.folderId,
    );
    const libId = match?.libraryId ?? selectedLibraryIdRef.current;
    if (!libId) return;
    const resumeIdx = getResumePageIndex(
      mostRecentProgress,
      mostRecentProgress.totalPages,
    );
    void navigateToGlobalFolder(libId, mostRecentProgress.folderId, resumeIdx);
  }, [globalFolders, mostRecentProgress, navigateToGlobalFolder]);

  const handleOpenRandomFolder = useCallback(() => {
    const readable =
      globalFolders.length > 0
        ? globalFolders.filter((f) => f.imageCount > 0)
        : folders
            .filter((f) => f.imageCount > 0 && selectedLibraryIdRef.current)
            .map<GlobalFolderItem>((f) => ({
              folderId: f.id,
              folderName: f.name,
              relativePath: f.relativePath,
              libraryId: selectedLibraryIdRef.current!,
              libraryName: "",
              imageCount: f.imageCount,
              subfolderCount: f.subfolderCount,
            }));
    if (readable.length === 0) return;
    const chosen = readable[Math.floor(Math.random() * readable.length)];
    void navigateToGlobalFolder(chosen.libraryId, chosen.folderId);
  }, [folders, globalFolders, navigateToGlobalFolder]);

  const handleChangeDefaultReadingMode = useCallback(
    (mode: DefaultReadingMode) => {
      handleUpdateSettings({ ...appSettings, defaultReadingMode: mode });
      const label =
        mode === "webtoon"
          ? "Webtoon"
          : mode === "double"
            ? "Double page"
            : "Page simple";
      setStatusBanner(`Mode de lecture par défaut : ${label}.`);
    },
    [appSettings, handleUpdateSettings],
  );

  const handleSearchPaletteImages = useCallback(
    (q: string) => searchGlobalImages(q, 20),
    [],
  );

  const handleResetSettings = useCallback(() => {
    void resetAppSettings()
      .then((defaults) => {
        setAppSettings(defaults);
        setStatusBanner("Paramètres réinitialisés par défaut.");
      })
      .catch((err: unknown) => {
        setErrorMessage(`Impossible de réinitialiser les paramètres : ${String(err)}`);
      });
  }, []);

  const handlePickQuickCopyDestination = useCallback(() => {
    void pickQuickCopyDestination()
      .then((dest) => {
        setQuickCopyDestination(dest);
        if (dest) {
          setStatusBanner(`Dossier de copie rapide défini : ${dest}`);
        }
      })
      .catch((err: unknown) => {
        setErrorMessage(`Impossible de définir le dossier de copie rapide : ${String(err)}`);
      });
  }, []);

  const handleClearQuickCopyDestination = useCallback(() => {
    void clearQuickCopyDestination()
      .then(() => {
        setQuickCopyDestination(null);
        setStatusBanner("Dossier de copie rapide effacé.");
      })
      .catch((err: unknown) => {
        setErrorMessage(String(err));
      });
  }, []);

  const handleQuickCopyFolder = useCallback(
    async (folder: FolderEntry, allowDuplicate = false) => {
      setBusy(true);
      setErrorMessage(null);
      try {
        const res = await quickCopyFolder(folder.id, allowDuplicate);
        if (res.skipped) {
          setQuickCopyConflict({ folder, existingName: res.finalName });
          return;
        }
        if (res.affectedLibraryIds.length > 0) {
          const libs = await listLibraries();
          setLibraries(libs);
          if (
            selectedLibraryIdRef.current &&
            res.affectedLibraryIds.includes(selectedLibraryIdRef.current)
          ) {
            await refreshLibraryKeepingLocation(selectedLibraryIdRef.current);
          }
        }
        setStatusBanner(
          `Copie rapide réussie : « ${res.finalName} » (${res.filesProcessed} fichiers).`,
        );
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [refreshLibraryKeepingLocation],
  );

  const handleConfirmQuickCopyDuplicate = useCallback(async () => {
    if (!quickCopyConflict) return;
    const { folder } = quickCopyConflict;
    setQuickCopyConflict(null);
    await handleQuickCopyFolder(folder, true);
  }, [handleQuickCopyFolder, quickCopyConflict]);

  const handleQuickCopyImage = useCallback(async (image: ImageEntry) => {
    setErrorMessage(null);
    try {
      const res = await quickCopyImage(image.id);
      setStatusBanner(`Image copiée rapidement : « ${res.finalName} ».`);
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  }, []);

  const handleClearThumbnailCache = useCallback(() => {
    setClearingCache(true);
    void clearThumbnailCache()
      .then(async (removed) => {
        const stats = await getThumbnailCacheStats();
        setCacheStats(stats);
        setStatusBanner(
          `Cache des miniatures vidé (${removed} ${removed > 1 ? "fichiers supprimés" : "fichier supprimé"}).`,
        );
      })
      .catch((err: unknown) => {
        setErrorMessage(`Impossible de vider le cache : ${String(err)}`);
      })
      .finally(() => {
        setClearingCache(false);
      });
  }, []);

  const handleCheckUpdateManual = useCallback(async () => {
    setCheckingUpdate(true);
    setErrorMessage(null);
    try {
      const res = await checkForUpdate();
      if (res.updateAvailable) {
        setAvailableUpdate(res);
        setStatusBanner(`Nouvelle version v${res.latestVersion} disponible !`);
      } else {
        setAvailableUpdate(null);
        setStatusBanner(`Shiori est à jour (v${res.currentVersion}).`);
      }
    } catch (err: unknown) {
      setErrorMessage(`Impossible de vérifier les mises à jour : ${String(err)}`);
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getMetadataLoadWarning()
      .then((warning) => {
        if (active && warning) {
          setMetadataLoadWarning(warning);
        }
      })
      .catch(() => {
        // Ignore if unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  const handleRestoreLatestMetadataBackup = useCallback(async () => {
    setRestoringMetadataBackup(true);
    setErrorMessage(null);
    try {
      const summary = await restoreLatestMetadataBackup();
      const [nextProgress, nextMeta, nextBookmarks, nextColors, nextFavs] =
        await Promise.all([
          listReadingProgress(),
          listFolderMetadata(),
          listBookmarks(),
          listTagColors(),
          listFavoriteFolders(),
        ]);
      setProgressByFolder(nextProgress);
      setMetadataByFolder(nextMeta);
      setBookmarks(nextBookmarks);
      setTagColors(nextColors);
      setFavoriteIds(new Set(nextFavs));
      setMetadataLoadWarning(null);
      setStatusBanner(
        `Dernière sauvegarde restaurée (${summary.folderCount} dossiers, ${summary.bookmarkCount} marque-pages).`,
      );
    } catch (err: unknown) {
      setErrorMessage(
        `Impossible de restaurer la sauvegarde automatique : ${String(err)}`,
      );
    } finally {
      setRestoringMetadataBackup(false);
    }
  }, []);

  const handleDismissMetadataLoadWarning = useCallback(async () => {
    setMetadataLoadWarning(null);
    try {
      await dismissMetadataLoadWarning();
    } catch {
      // Ignore dismiss error
    }
  }, []);

  useEffect(() => {
    let active = true;
    let cleanup: (() => void) | null = null;
    void subscribeUpdateProgressEvents((event) => {
      if (!active) return;
      setUpdateProgress(event);
    }).then((unlisten) => {
      if (!active) {
        unlisten();
      } else {
        cleanup = unlisten;
      }
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    setInstallingUpdate(true);
    setUpdateProgress({
      phase: "downloading",
      percent: 0,
      downloadedBytes: 0,
      totalBytes: null,
    });
    setErrorMessage(null);
    try {
      const res = await installLatestUpdate();
      setUpdateProgress({
        phase: "installing",
        percent: 100,
        downloadedBytes: 0,
        totalBytes: null,
      });
      setStatusBanner(
        `Mise à jour v${res.latestVersion} vérifiée — installation silencieuse et redémarrage automatique…`,
      );
    } catch (err: unknown) {
      setUpdateProgress(null);
      setErrorMessage(`Échec de l'installation de la mise à jour : ${String(err)}`);
    } finally {
      setInstallingUpdate(false);
    }
  }, []);

  const onCheckUpdateClick = useCallback(
    () => void handleCheckUpdateManual(),
    [handleCheckUpdateManual],
  );

  const handleClearSearch = useCallback(() => setSearchQuery(""), []);
  const handleToggleSortDirection = useCallback(
    () => setSortDirection((prev) => (prev === "asc" ? "desc" : "asc")),
    [],
  );

  const handleAddLibrary = useCallback(async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const result = await addLibrary();
      if (!result) {
        return;
      }
      const updatedLibs = await listLibraries();
      setLibraries(updatedLibs);
      setSelectedLibraryId(result.library.id);
      const nextIndex = buildFolderIndex(result.folders);
      setFolders(result.folders);
      setSearchQuery("");

      const libSeq = ++libraryRequestSeqRef.current;
      const folderSeq = ++folderRequestSeqRef.current;
      const startFolder = nextIndex.rootFolder ?? result.folders[0] ?? null;
      setCurrentFolderId(startFolder?.id ?? null);
      commitFolderHistory(createFolderHistory(startFolder?.id ?? null));
      setExpandedIds(startFolder ? new Set([startFolder.id]) : new Set());
      setImages([]);
      if (startFolder && startFolder.imageCount > 0) {
        const nextImages = await listFolderImages(startFolder.id);
        if (
          libSeq === libraryRequestSeqRef.current &&
          folderSeq === folderRequestSeqRef.current
        ) {
          setImages(nextImages);
        }
      }
      setStatusBanner(
        `Bibliothèque « ${result.library.name} » indexée en ${result.scanDurationMs} ms (${result.library.imageCount} images).`,
      );
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  }, [commitFolderHistory]);

  const handleRescan = useCallback(
    async (libraryId: string) => {
      setBusy(true);
      setErrorMessage(null);
      setSyncStatusByLibrary((prev) => ({
        ...prev,
        [libraryId]: {
          state: "syncing",
          lastSyncMs: prev[libraryId]?.lastSyncMs ?? null,
          message: null,
        },
      }));
      try {
        const result = await rescanLibrary(libraryId);
        const updatedLibs = await listLibraries();
        setLibraries(updatedLibs);
        if (selectedLibraryIdRef.current === libraryId) {
          await refreshLibraryKeepingLocation(libraryId);
        }
        setSyncStatusByLibrary((prev) => ({
          ...prev,
          [libraryId]: {
            state: appSettings.watchLibraries ? "watching" : "stopped",
            lastSyncMs: Date.now(),
            message: null,
          },
        }));
        setStatusBanner(
          `Index actualisé en ${result.scanDurationMs} ms (${result.library.imageCount} images).`,
        );
      } catch (err: unknown) {
        setSyncStatusByLibrary((prev) => ({
          ...prev,
          [libraryId]: {
            state: "error",
            lastSyncMs: prev[libraryId]?.lastSyncMs ?? null,
            message: String(err),
          },
        }));
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [appSettings.watchLibraries, refreshLibraryKeepingLocation],
  );
  handleRescanRef.current = handleRescan;

  const handleRemoveLibrary = useCallback(
    async (libraryId: string) => {
      setBusy(true);
      setErrorMessage(null);
      try {
        const remaining = await removeLibrary(libraryId);
        setLibraries(remaining);
        if (selectedLibraryIdRef.current === libraryId) {
          const nextId = remaining[0]?.id ?? null;
          setSelectedLibraryId(nextId);
          if (nextId) {
            await loadLibraryDetails(nextId);
          } else {
            libraryRequestSeqRef.current += 1;
            folderRequestSeqRef.current += 1;
            setFolders([]);
            setCurrentFolderId(null);
            commitFolderHistory(createFolderHistory(null));
            setExpandedIds(new Set());
            setImages([]);
          }
        }
        setStatusBanner("Bibliothèque retirée de Shiori.");
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [commitFolderHistory, loadLibraryDetails],
  );

  const onAddLibraryClick = useCallback(
    () => void handleAddLibrary(),
    [handleAddLibrary],
  );
  const seriesList = useMemo(
    () => (seriesOpen ? buildSeriesList(folders, progressByFolder) : []),
    [seriesOpen, folders, progressByFolder],
  );
  const missingChaptersByFolder = useMemo(
    () => buildMissingChaptersByFolderMap(folderIndex.childrenByParent),
    [folderIndex.childrenByParent],
  );

  const handleMarkSeriesReadStatus = useCallback(
    async (series: SeriesSummary, markRead: boolean) => {
      flushPendingProgress();
      const batchLabel = markRead
        ? `${series.folder.name} marquée comme lue (${series.chapters.length} chapitres)`
        : `${series.folder.name} marquée comme non lue (${series.chapters.length} chapitres)`;
      const undoSnapshot = buildReadStatusUndoBatch(
        batchLabel,
        series.chapters,
        progressByFolder,
      );
      try {
        const updates: Array<[string, ReadingProgress | null]> = [];
        for (const chapter of series.chapters) {
          const updated = await setFolderReadStatus(
            chapter.id,
            Math.max(1, chapter.imageCount),
            markRead,
          );
          updates.push([chapter.id, updated]);
        }
        setProgressByFolder((prev) => {
          const next = { ...prev };
          for (const [fid, updated] of updates) {
            if (updated) {
              next[fid] = updated;
            } else {
              delete next[fid];
            }
          }
          return next;
        });
        setSeriesUndoBatch(undoSnapshot);
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [flushPendingProgress, progressByFolder],
  );

  const handleUndoReadStatus = useCallback(async () => {
    if (!seriesUndoBatch) {
      return;
    }
    const batch = seriesUndoBatch;
    setSeriesUndoBatch(null);
    try {
      const updates: Array<[string, ReadingProgress | null]> = [];
      for (const entry of batch.entries) {
        const updated = await setFolderReadStatus(
          entry.folderId,
          entry.totalPages,
          entry.wasRead,
        );
        updates.push([entry.folderId, updated]);
      }
      setProgressByFolder((prev) => {
        const next = { ...prev };
        for (const [fid, updated] of updates) {
          if (updated) {
            next[fid] = updated;
          } else {
            delete next[fid];
          }
        }
        return next;
      });
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  }, [seriesUndoBatch]);

  const handleOpenNextChapterFromSeries = useCallback(
    (chapter: FolderEntry) => {
      setSeriesOpen(false);
      setHomeOpen(false);
      setStatsOpen(false);
      void openChapterInViewer(chapter, false);
    },
    [openChapterInViewer],
  );

  const handleOpenSeriesFolder = useCallback(
    (seriesFolder: FolderEntry) => {
      setSeriesOpen(false);
      setHomeOpen(false);
      setStatsOpen(false);
      handleOpenFolder(seriesFolder);
    },
    [handleOpenFolder],
  );

  const onSelectLibraryClick = useCallback(
    (libraryId: string) => {
      setHomeOpen(false);
      setSeriesOpen(false);
      setStatsOpen(false);
      setDuplicatesOpen(false);
      void handleSelectLibrary(libraryId);
    },
    [handleSelectLibrary],
  );
  const onSidebarSelectFolder = useCallback(
    (folder: FolderEntry, event?: React.MouseEvent<HTMLButtonElement>) => {
      if (event && (event.shiftKey || event.ctrlKey || event.metaKey)) {
        setFolderSelection((prev) =>
          applyFolderSelectionClick(prev, visibleTreeFolderIds, folder.id, {
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
          }),
        );
        return;
      }
      setHomeOpen(false);
      setSeriesOpen(false);
      setStatsOpen(false);
      setDuplicatesOpen(false);
      preserveTreeSelectionForFolderIdRef.current =
        folder.parentId !== null ? folder.id : null;
      setFolderSelection(
        folder.parentId !== null
          ? { selectedIds: new Set<string>([folder.id]), anchorId: folder.id }
          : createEmptyFolderSelection(),
      );
      handleOpenFolder(folder);
    },
    [handleOpenFolder, visibleTreeFolderIds],
  );
  const onToggleHomeClick = useCallback(() => {
    setSeriesOpen(false);
    setStatsOpen(false);
    setDuplicatesOpen(false);
    setHomeOpen((prev) => !prev);
  }, []);
  const handleExportReadingData = useCallback(async () => {
    setBackupFeedback(null);
    setErrorMessage(null);
    try {
      const summary = await exportReadingDataViaDialog();
      if (summary) {
        setBackupFeedback(
          `Sauvegarde exportée (${summary.folderCount} dossiers, ${summary.bookmarkCount} marque-pages).`,
        );
      }
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  }, []);

  const handleImportReadingData = useCallback(async () => {
    setBackupFeedback(null);
    setErrorMessage(null);
    try {
      const summary = await importReadingDataViaDialog();
      if (summary) {
        const [nextProgress, nextMeta, nextBookmarks, nextColors] =
          await Promise.all([
            listReadingProgress(),
            listFolderMetadata(),
            listBookmarks(),
            listTagColors(),
          ]);
        setProgressByFolder(nextProgress);
        setMetadataByFolder(nextMeta);
        setBookmarks(nextBookmarks);
        setTagColors(nextColors);
        setBackupFeedback(
          `Sauvegarde restaurée (${summary.folderCount} dossiers, ${summary.bookmarkCount} marque-pages).`,
        );
      }
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  }, []);

  useEffect(() => {
    const folderId = currentFolder?.id ?? null;
    if (!folderId) {
      setCurrentComicInfo(null);
      return;
    }
    let cancelled = false;
    void getFolderComicInfo(folderId)
      .then((info) => {
        if (!cancelled) {
          setCurrentComicInfo(info);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCurrentComicInfo(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentFolder?.id]);

  const handleCombinedFilterChange = useCallback(
    (next: FolderFilterCriteria) => {
      setCombinedFilter(next);
      setActiveSavedFilterId(null);
    },
    [],
  );

  const handleSaveFilter = useCallback(
    (name: string, criteria: FolderFilterCriteria) => {
      setSavedFilters((prev) => {
        const next = upsertSavedFilter(prev, name, criteria);
        saveSavedFilters(next);
        const created = next.find(
          (f) => f.name.toLowerCase() === name.trim().toLowerCase(),
        );
        if (created) {
          setActiveSavedFilterId(created.id);
        }
        return next;
      });
    },
    [],
  );

  const handleApplySavedFilter = useCallback((filter: SavedFolderFilter) => {
    setHomeOpen(false);
    setSeriesOpen(false);
    setStatsOpen(false);
    setCombinedFilter({
      ...filter.criteria,
      tags: [...filter.criteria.tags],
    });
    setActiveSavedFilterId(filter.id);
  }, []);

  const handleDeleteSavedFilter = useCallback((filterId: string) => {
    setSavedFilters((prev) => {
      const next = prev.filter((f) => f.id !== filterId);
      saveSavedFilters(next);
      return next;
    });
    setActiveSavedFilterId((prev) => (prev === filterId ? null : prev));
  }, []);

  const onToggleSeriesClick = useCallback(() => {
    setHomeOpen(false);
    setStatsOpen(false);
    setDuplicatesOpen(false);
    setSeriesOpen((prev) => !prev);
  }, []);
  const handleUpdateCustomShortcuts = useCallback((next: ShortcutMap) => {
    setCustomShortcuts(next);
    saveCustomShortcuts(next);
  }, []);

  const handleSetCustomCover = useCallback(
    async (targetFolderId: string, image: ImageEntry, targetLabel: string) => {
      setErrorMessage(null);
      try {
        const updated = await setFolderCustomCover(targetFolderId, image.id);
        setMetadataByFolder((prev) => ({ ...prev, [targetFolderId]: updated }));
        setFolders((prev) =>
          prev.map((f) =>
            f.id === targetFolderId ? { ...f, coverImageId: image.id } : f,
          ),
        );
        setStatusBanner(
          `Couverture de ${targetLabel} mise à jour (« ${image.name} »).`,
        );
      } catch (err: unknown) {
        setErrorMessage(String(err));
      }
    },
    [],
  );

  const onToggleStatsClick = useCallback(() => {
    flushReadingLog(true);
    setHomeOpen(false);
    setSeriesOpen(false);
    setDuplicatesOpen(false);
    setStatsOpen((prev) => !prev);
  }, [flushReadingLog]);
  const runDuplicateScan = useCallback(
    async (allLibraries: boolean) => {
      setDuplicatesScanning(true);
      setErrorMessage(null);
      try {
        const groups = await findDuplicateFolders(
          allLibraries ? null : selectedLibraryIdRef.current,
        );
        setDuplicateGroups(groups);
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setDuplicatesScanning(false);
      }
    },
    [],
  );
  const onToggleDuplicatesClick = useCallback(() => {
    setHomeOpen(false);
    setSeriesOpen(false);
    setStatsOpen(false);
    setDuplicatesOpen((prev) => {
      const next = !prev;
      if (next) {
        void runDuplicateScan(duplicatesAllLibs);
      }
      return next;
    });
  }, [duplicatesAllLibs, runDuplicateScan]);
  const handleToggleDuplicatesScope = useCallback(
    (allLibraries: boolean) => {
      setDuplicatesAllLibs(allLibraries);
      void runDuplicateScan(allLibraries);
    },
    [runDuplicateScan],
  );
  const handleOpenDuplicateItem = useCallback(
    (item: DuplicateItem) => {
      setDuplicatesOpen(false);
      const existing = folderIndex.byId.get(item.folderId);
      if (existing) {
        handleOpenFolder(existing);
        return;
      }
      void handleSelectLibrary(item.libraryId);
    },
    [folderIndex, handleOpenFolder, handleSelectLibrary],
  );
  const handleTrashDuplicateItem = useCallback(async (item: DuplicateItem) => {
    setErrorMessage(null);
    try {
      await trashFolder(item.folderId);
      setDuplicateGroups((prev) =>
        prev
          .map((g) => ({
            ...g,
            items: g.items.filter((entry) => entry.folderId !== item.folderId),
          }))
          .filter((g) => g.items.length >= 2),
      );
      setStatusBanner(`« ${item.name} » envoyé à la corbeille.`);
      const activeLibId = selectedLibraryIdRef.current;
      if (activeLibId === item.libraryId) {
        await refreshLibraryKeepingLocation(activeLibId);
      }
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  }, [refreshLibraryKeepingLocation]);
  const handleConvertFolderToCbz = useCallback(
    async (folder: FolderEntry) => {
      setErrorMessage(null);
      setBusy(true);
      try {
        const res = await convertFolderToCbzViaDialog(folder.id);
        if (!res) return;
        setStatusBanner(
          `Archive « ${res.finalName ?? folder.name} » créée (${res.filesProcessed} pages).`,
        );
        const [nextProgress, nextMeta] = await Promise.all([
          listReadingProgress(),
          listFolderMetadata(),
        ]);
        setProgressByFolder(nextProgress);
        setMetadataByFolder(nextMeta);
        const activeLibId = selectedLibraryIdRef.current;
        if (activeLibId && res.affectedLibraryIds.includes(activeLibId)) {
          await refreshLibraryKeepingLocation(activeLibId);
        }
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [refreshLibraryKeepingLocation],
  );
  const handleExtractArchiveFolder = useCallback(
    async (folder: FolderEntry) => {
      setErrorMessage(null);
      setBusy(true);
      try {
        const res = await extractArchiveFolderViaDialog(folder.id);
        if (!res) return;
        setStatusBanner(
          `Dossier « ${res.finalName ?? folder.name} » extrait (${res.filesProcessed} pages).`,
        );
        const [nextProgress, nextMeta] = await Promise.all([
          listReadingProgress(),
          listFolderMetadata(),
        ]);
        setProgressByFolder(nextProgress);
        setMetadataByFolder(nextMeta);
        const activeLibId = selectedLibraryIdRef.current;
        if (activeLibId && res.affectedLibraryIds.includes(activeLibId)) {
          await refreshLibraryKeepingLocation(activeLibId);
        }
      } catch (err: unknown) {
        setErrorMessage(String(err));
      } finally {
        setBusy(false);
      }
    },
    [refreshLibraryKeepingLocation],
  );
  const handleClearReadingStats = useCallback(() => {
    clearReadingLog();
    readingLogRef.current = [];
    readingSessionRef.current = null;
    setReadingLog([]);
  }, []);
  const readingStats = useMemo(
    () => (statsOpen ? computeReadingStats(readingLog) : null),
    [statsOpen, readingLog],
  );
  const onOpenBookmarksClick = useCallback(() => setBookmarksOpen(true), []);
  const onOpenReadingQueueClick = useCallback(
    () => setReadingQueueOpen(true),
    [],
  );

  const allKnownFoldersById = useMemo(() => {
    const map = new Map<string, FolderEntry>();
    for (const g of globalFolders) {
      map.set(g.folderId, {
        id: g.folderId,
        libraryId: g.libraryId,
        parentId: null,
        name: g.folderName,
        relativePath: g.relativePath,
        imageCount: g.imageCount,
        subfolderCount: g.subfolderCount,
        totalImageCount: g.imageCount,
        coverImageId: null,
      });
    }
    for (const f of folders) {
      map.set(f.id, f);
    }
    return map;
  }, [folders, globalFolders]);

  const queuedFolderItems = useMemo<QueuedFolderItem[]>(
    () =>
      readingQueue.map((folderId) => ({
        folderId,
        folder: allKnownFoldersById.get(folderId) ?? null,
      })),
    [allKnownFoldersById, readingQueue],
  );

  const nextQueuedFolder = useMemo(() => {
    const isCurrentInQueue = Boolean(
      currentFolder && readingQueue.includes(currentFolder.id),
    );
    if (!queuePlaybackActive && !isCurrentInQueue) {
      return null;
    }
    const nextId = resolveNextQueuedFolderId(
      readingQueue,
      currentFolder?.id ?? null,
      queuePlaybackActive,
    );
    return nextId ? (allKnownFoldersById.get(nextId) ?? null) : null;
  }, [allKnownFoldersById, currentFolder, queuePlaybackActive, readingQueue]);

  const handleAddToReadingQueue = useCallback(
    (clickedFolder: FolderEntry) => {
      const rawTargets: FolderEntry[] =
        folderSelection.selectedIds.has(clickedFolder.id) &&
        folderSelection.selectedIds.size > 1
          ? Array.from(folderSelection.selectedIds)
              .map((id) => folderIndex.byId.get(id))
              .filter((f): f is FolderEntry => Boolean(f && f.parentId !== null))
          : [clickedFolder];

      const idsToAdd: string[] = [];
      for (const target of rawTargets) {
        if (target.imageCount > 0) {
          idsToAdd.push(target.id);
        } else {
          // If it's a series/container folder, enqueue its readable child chapters in order
          const children = folderIndex.childrenByParent.get(target.id) ?? [];
          const readableChildren = children.filter((c) => c.imageCount > 0);
          if (readableChildren.length > 0) {
            for (const ch of readableChildren) {
              idsToAdd.push(ch.id);
            }
          } else {
            idsToAdd.push(target.id);
          }
        }
      }

      const next = enqueueFolders(readingQueueRef.current, idsToAdd);
      const addedCount = next.length - readingQueueRef.current.length;
      persistReadingQueue(next);
      if (addedCount > 0) {
        setStatusBanner(
          addedCount === 1
            ? `« ${clickedFolder.name} » ajouté à la file « À lire ensuite ».`
            : `${addedCount} dossiers ajoutés à la file « À lire ensuite ».`,
        );
      } else {
        setStatusBanner(
          `« ${clickedFolder.name} » est déjà dans la file « À lire ensuite ».`,
        );
      }
    },
    [folderIndex, folderSelection.selectedIds, persistReadingQueue],
  );

  const handlePlayQueuedFolder = useCallback(
    (folder: FolderEntry) => {
      setReadingQueueOpen(false);
      setHomeOpen(false);
      setSeriesOpen(false);
      setStatsOpen(false);
      setDuplicatesOpen(false);
      setQueuePlaybackActive(true);
      if (folder.libraryId === selectedLibraryId) {
        void openChapterInViewer(folder, false);
      } else {
        void navigateToGlobalFolder(folder.libraryId, folder.id, 0);
      }
    },
    [navigateToGlobalFolder, openChapterInViewer, selectedLibraryId],
  );

  const handleStartReadingQueue = useCallback(() => {
    const first = queuedFolderItems.find((item) => item.folder !== null)?.folder;
    if (first) {
      handlePlayQueuedFolder(first);
    }
  }, [handlePlayQueuedFolder, queuedFolderItems]);

  const handleMoveQueueItem = useCallback(
    (index: number, delta: -1 | 1) => {
      persistReadingQueue(moveQueueItem(readingQueueRef.current, index, delta));
    },
    [persistReadingQueue],
  );

  const handleReorderQueueItem = useCallback(
    (fromIndex: number, toIndex: number) => {
      persistReadingQueue(
        reorderQueueItem(readingQueueRef.current, fromIndex, toIndex),
      );
    },
    [persistReadingQueue],
  );

  const handleRemoveFromQueue = useCallback(
    (folderId: string) => {
      persistReadingQueue(removeFromQueue(readingQueueRef.current, folderId));
    },
    [persistReadingQueue],
  );

  const handleClearReadingQueue = useCallback(() => {
    setQueuePlaybackActive(false);
    persistReadingQueue([]);
  }, [persistReadingQueue]);
  const onQuickCopyImageClick = useCallback(
    (img: ImageEntry) => {
      void handleQuickCopyImage(img);
    },
    [handleQuickCopyImage],
  );
  const onRescanLibraryClick = useCallback(
    (libraryId: string) => void handleRescan(libraryId),
    [handleRescan],
  );
  const onRemoveLibraryClick = useCallback(
    (libraryId: string) => void handleRemoveLibrary(libraryId),
    [handleRemoveLibrary],
  );

  const newCountsByLibrary = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [libId, ids] of Object.entries(newFolderIdsByLibrary)) {
      if (ids.length > 0) counts[libId] = ids.length;
    }
    return counts;
  }, [newFolderIdsByLibrary]);

  const currentLibraryNewFolderIds = useMemo(
    () =>
      new Set(
        selectedLibraryId ? (newFolderIdsByLibrary[selectedLibraryId] ?? []) : [],
      ),
    [newFolderIdsByLibrary, selectedLibraryId],
  );

  const isSearching = searchQuery.trim().length > 0;
  const parentFolder = currentFolder?.parentId
    ? (folderIndex.byId.get(currentFolder.parentId) ?? null)
    : null;

  const activeSeriesPreferenceFolderId = useMemo(() => {
    if (!currentFolder) return null;
    const trail = getBreadcrumb(folderIndex, currentFolder.id);
    return trail.length >= 2 ? trail[1].id : currentFolder.id;
  }, [currentFolder, folderIndex]);

  const activeSeriesPreferenceFolderIdRef = useRef<string | null>(null);
  activeSeriesPreferenceFolderIdRef.current = activeSeriesPreferenceFolderId;

  const activeSeriesReadingPrefs = activeSeriesPreferenceFolderId
    ? (metadataByFolder[activeSeriesPreferenceFolderId]?.readingPreferences ??
      null)
    : null;

  const resolvedViewerDefaults = useMemo(() => {
    const sameSeriesSession =
      viewerSessionRef.current &&
      viewerSessionRef.current.seriesFolderId === activeSeriesPreferenceFolderId
        ? viewerSessionRef.current
        : null;
    return {
      readingMode:
        sameSeriesSession?.readingMode ??
        activeSeriesReadingPrefs?.readingMode ??
        appSettings.defaultReadingMode,
      readingDirection:
        sameSeriesSession?.readingDirection ??
        activeSeriesReadingPrefs?.readingDirection ??
        currentComicInfo?.readingDirection ??
        appSettings.defaultReadingDirection,
      fitMode:
        sameSeriesSession?.fitMode ??
        activeSeriesReadingPrefs?.fitMode ??
        appSettings.defaultFitMode,
      isolateCover:
        sameSeriesSession?.isolateCover ??
        activeSeriesReadingPrefs?.isolateCover ??
        appSettings.isolateCover,
      scalingFilter:
        sameSeriesSession?.scalingFilter ??
        activeSeriesReadingPrefs?.scalingFilter ??
        ("smooth" as const),
    };
  }, [
    activeSeriesPreferenceFolderId,
    activeSeriesReadingPrefs,
    appSettings.defaultFitMode,
    appSettings.defaultReadingDirection,
    appSettings.defaultReadingMode,
    appSettings.isolateCover,
    currentComicInfo?.readingDirection,
  ]);

  useEffect(() => {
    if (viewerPageIndex === null || !activeSeriesPreferenceFolderId) {
      viewerInitialSeriesPrefsRef.current = null;
      return;
    }
    if (
      viewerInitialSeriesPrefsRef.current?.seriesFolderId !==
      activeSeriesPreferenceFolderId
    ) {
      viewerInitialSeriesPrefsRef.current = {
        seriesFolderId: activeSeriesPreferenceFolderId,
        ...resolvedViewerDefaults,
      };
    }
  }, [activeSeriesPreferenceFolderId, resolvedViewerDefaults, viewerPageIndex]);

  const handleViewerSessionChange = useCallback(
    (session: ViewerSessionState) => {
      const seriesId = activeSeriesPreferenceFolderIdRef.current;
      viewerSessionRef.current = { ...session, seriesFolderId: seriesId };
      if (!seriesId || temporarySession) {
        return;
      }
      const baseline = viewerInitialSeriesPrefsRef.current;
      if (!baseline || baseline.seriesFolderId !== seriesId) {
        return;
      }
      const changed =
        session.readingMode !== baseline.readingMode ||
        session.readingDirection !== baseline.readingDirection ||
        session.fitMode !== baseline.fitMode ||
        session.isolateCover !== baseline.isolateCover ||
        session.scalingFilter !== baseline.scalingFilter;
      if (!changed) {
        return;
      }
      const nextPrefs = {
        readingMode: session.readingMode,
        readingDirection: session.readingDirection,
        fitMode: session.fitMode,
        isolateCover: session.isolateCover,
        scalingFilter: session.scalingFilter,
      };
      viewerInitialSeriesPrefsRef.current = {
        seriesFolderId: seriesId,
        ...nextPrefs,
      };
      setMetadataByFolder((prev) => {
        const existing = prev[seriesId];
        return {
          ...prev,
          [seriesId]: existing
            ? { ...existing, readingPreferences: nextPrefs }
            : {
                folderId: seriesId,
                favorite: false,
                tags: [],
                readingPreferences: nextPrefs,
                updatedAtMs: Date.now(),
              },
        };
      });
      void setFolderReadingPreferences(seriesId, nextPrefs)
        .then((updated) => {
          setMetadataByFolder((prev) => ({ ...prev, [seriesId]: updated }));
        })
        .catch(() => {
          // Non-fatal: keep optimistic in-memory state
        });
    },
    [temporarySession],
  );

  const handleViewerQuickCopyImage = useCallback(
    (img: ImageEntry) => {
      void handleQuickCopyImage(img);
    },
    [handleQuickCopyImage],
  );

  const handleViewerToggleBookmark = useCallback(
    (idx: number, img: ImageEntry) => {
      void handleToggleBookmark(idx, img);
    },
    [handleToggleBookmark],
  );

  const handleViewerUpdateBookmarkNote = useCallback(
    (idx: number, img: ImageEntry, note: string) => {
      void handleUpdateBookmarkNote(idx, img, note);
    },
    [handleUpdateBookmarkNote],
  );

  const handleViewerPreviousChapter = useCallback(() => {
    if (previousReadableChapter) {
      void openChapterInViewer(previousReadableChapter, true);
    }
  }, [openChapterInViewer, previousReadableChapter]);

  const effectiveNextChapter = nextQueuedFolder ?? nextReadableChapter;

  // Preload the next chapter's image list and first 2 pages when within 3 pages of the end (SHI-156)
  const prefetchedNextChapterIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      viewerPageIndex === null ||
      !appSettings.prefetchEnabled ||
      !effectiveNextChapter ||
      images.length === 0
    ) {
      return;
    }
    const remainingPages = images.length - 1 - viewerPageIndex;
    if (remainingPages > 3) {
      return;
    }
    if (prefetchedNextChapterIdRef.current === effectiveNextChapter.id) {
      return;
    }
    prefetchedNextChapterIdRef.current = effectiveNextChapter.id;

    let cancelled = false;
    const warmFirstPages = (nextList: readonly ImageEntry[]) => {
      if (cancelled || nextList.length === 0 || typeof Image === "undefined") {
        return;
      }
      const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const targetWidth = Math.round(
        Math.max(window.innerWidth || 1920, window.screen?.width || 1920) * dpr,
      );
      for (const entry of nextList.slice(0, 2)) {
        const img = new Image();
        img.decoding = "async";
        img.fetchPriority = "low";
        img.src = entry.isAnimatedGif
          ? getThumbnailUrl(entry.id, "grid", entry)
          : getViewImageUrl(entry.id, targetWidth, entry);
      }
    };

    const cached = folderImagesCacheRef.current.get(effectiveNextChapter.id);
    if (cached) {
      warmFirstPages(cached);
    } else {
      void listFolderImages(effectiveNextChapter.id)
        .then((nextList) => {
          folderImagesCacheRef.current.set(effectiveNextChapter.id, nextList);
          warmFirstPages(nextList);
        })
        .catch(() => {
          if (prefetchedNextChapterIdRef.current === effectiveNextChapter.id) {
            prefetchedNextChapterIdRef.current = null;
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    appSettings.prefetchEnabled,
    effectiveNextChapter,
    images.length,
    viewerPageIndex,
  ]);

  // Opportunistic idle thumbnail warmup at QueuePriority::Prefetch / WorkerPriority::Lowest (SHI-154)
  useEffect(() => {
    if (!appSettings.prefetchEnabled || viewerPageIndex !== null) {
      return;
    }
    const targetFolderId = currentFolder?.imageCount ? currentFolder.id : null;
    const nextChapterId = effectiveNextChapter?.id ?? null;
    if (!targetFolderId && !nextChapterId) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (targetFolderId) {
        void warmFolderThumbnails(targetFolderId, 64).catch(() => {});
      } else if (nextChapterId) {
        void warmFolderThumbnails(nextChapterId, 24).catch(() => {});
      }
    }, 2500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    appSettings.prefetchEnabled,
    currentFolder?.id,
    currentFolder?.imageCount,
    effectiveNextChapter?.id,
    viewerPageIndex,
  ]);

  const handleViewerNextChapter = useCallback(() => {
    const currentId = currentFolderIdRef.current;
    if (nextQueuedFolder) {
      if (currentId && readingQueueRef.current.includes(currentId)) {
        persistReadingQueue(removeFromQueue(readingQueueRef.current, currentId));
      }
      setQueuePlaybackActive(true);
      if (nextQueuedFolder.libraryId === selectedLibraryId) {
        void openChapterInViewer(nextQueuedFolder, false);
      } else {
        void navigateToGlobalFolder(
          nextQueuedFolder.libraryId,
          nextQueuedFolder.id,
          0,
        );
      }
      return;
    }
    if (nextReadableChapter) {
      void openChapterInViewer(nextReadableChapter, false);
    }
  }, [
    navigateToGlobalFolder,
    nextQueuedFolder,
    nextReadableChapter,
    openChapterInViewer,
    persistReadingQueue,
    selectedLibraryId,
  ]);

  // Toggle hidden performance diagnostics panel with Ctrl+Shift+D (SHI-164)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "d"
      ) {
        event.preventDefault();
        setPerfPanelOpen((prev) => {
          const next = !prev;
          if (next) {
            void getThumbnailCacheStats()
              .then(setCacheStats)
              .catch(() => {});
          }
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      <LibrarySidebar
        info={info}
        libraries={libraries}
        selectedLibraryId={selectedLibraryId}
        busy={busy}
        folderIndex={folderIndex}
        currentFolderId={currentFolder?.id ?? null}
        selectedFolderIds={folderSelection.selectedIds}
        recentlyOpenedIds={recentlyOpenedIds}
        missingChaptersByFolder={missingChaptersByFolder}
        expandedIds={expandedIds}
        onAddLibrary={onAddLibraryClick}
        onSelectLibrary={onSelectLibraryClick}
        onRescanLibrary={onRescanLibraryClick}
        onRemoveLibrary={onRemoveLibraryClick}
        onToggleExpand={handleToggleExpand}
        onSelectFolder={onSidebarSelectFolder}
        onFolderContextMenu={handleFolderContextMenu}
        checkingUpdate={checkingUpdate}
        homeOpen={homeOpen}
        onToggleHome={onToggleHomeClick}
        seriesOpen={seriesOpen}
        onToggleSeries={onToggleSeriesClick}
        statsOpen={statsOpen}
        onToggleStats={onToggleStatsClick}
        duplicatesOpen={duplicatesOpen}
        onToggleDuplicates={onToggleDuplicatesClick}
        savedFilters={savedFilters}
        activeSavedFilterId={activeSavedFilterId}
        onApplySavedFilter={handleApplySavedFilter}
        onDeleteSavedFilter={handleDeleteSavedFilter}
        newCountsByLibrary={newCountsByLibrary}
        syncStatusByLibrary={syncStatusByLibrary}
        watchEnabled={appSettings.watchLibraries}
        bookmarkCount={bookmarks.length}
        onOpenBookmarks={onOpenBookmarksClick}
        readingQueueCount={readingQueue.length}
        onOpenReadingQueue={onOpenReadingQueueClick}
        onCheckUpdate={onCheckUpdateClick}
        onOpenSettings={handleOpenSettings}
      />

      <main className="flex flex-1 flex-col overflow-hidden">
        {metadataLoadWarning && (
          <div
            role="alert"
            aria-label="Avertissement métadonnées"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/15 px-6 py-2.5 text-xs text-amber-100"
          >
            <span className="min-w-0 flex-1">{metadataLoadWarning.message}</span>
            <div className="flex items-center gap-2">
              {metadataLoadWarning.hasBackup && (
                <button
                  type="button"
                  disabled={restoringMetadataBackup}
                  onClick={() => void handleRestoreLatestMetadataBackup()}
                  className="rounded-lg bg-amber-600 px-3 py-1 font-medium text-white transition-colors hover:bg-amber-500 disabled:opacity-50"
                >
                  {restoringMetadataBackup
                    ? "Restauration…"
                    : "Restaurer la dernière sauvegarde"}
                </button>
              )}
              <button
                type="button"
                aria-label="Ignorer l'avertissement métadonnées"
                onClick={() => void handleDismissMetadataLoadWarning()}
                className="rounded p-1 text-amber-200/80 hover:bg-amber-500/20 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        {availableUpdate && (
          <div
            role="status"
            aria-label="Mise à jour disponible"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-500/30 bg-emerald-500/10 px-6 py-2.5 text-xs text-emerald-200"
          >
            <div className="flex flex-1 flex-col gap-1.5 min-w-0">
              <div className="flex items-center gap-2">
                <Download className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>
                  {installingUpdate && updateProgress ? (
                    updateProgress.phase === "verifying" ? (
                      <>Vérification cryptographique de la mise à jour v{availableUpdate.latestVersion}…</>
                    ) : updateProgress.phase === "installing" ? (
                      <>Installation silencieuse de v{availableUpdate.latestVersion} et redémarrage…</>
                    ) : (
                      <>
                        Téléchargement de v{availableUpdate.latestVersion}
                        {updateProgress.percent !== null
                          ? ` (${updateProgress.percent} %)`
                          : "…"}
                      </>
                    )
                  ) : (
                    <>
                      Nouvelle version{" "}
                      <strong className="text-white">v{availableUpdate.latestVersion}</strong>{" "}
                      disponible (actuelle : v{availableUpdate.currentVersion}).
                    </>
                  )}
                </span>
              </div>
              {installingUpdate && updateProgress && (
                <div
                  role="progressbar"
                  aria-label="Progression de la mise à jour"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={updateProgress.percent ?? 0}
                  className="h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-emerald-950/80"
                >
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-all duration-150"
                    style={{ width: `${updateProgress.percent ?? 100}%` }}
                  />
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={installingUpdate}
                onClick={() => void handleInstallUpdate()}
                className="rounded-lg bg-emerald-600 px-3 py-1 font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
              >
                {installingUpdate
                  ? updateProgress?.phase === "verifying"
                    ? "Vérification…"
                    : updateProgress?.phase === "installing"
                      ? "Redémarrage…"
                      : "Téléchargement…"
                  : "Télécharger et installer"}
              </button>
              <button
                type="button"
                aria-label="Ignorer la mise à jour"
                onClick={() => setAvailableUpdate(null)}
                className="rounded p-1 text-emerald-300/80 hover:bg-emerald-500/20 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        {temporarySession && (
          <div
            role="status"
            aria-label="Session temporaire"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-950/40 px-6 py-2 text-xs text-amber-100"
          >
            <div className="flex items-center gap-2">
              <FolderOpen className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              <span>
                Ouvert depuis l'Explorateur :{" "}
                <strong className="text-white">{temporarySession.displayName}</strong>{" "}
                (session temporaire, non enregistrée)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePromoteTemporarySession()}
                className="rounded-lg bg-amber-600 px-3 py-1 font-medium text-white transition-colors hover:bg-amber-500 disabled:opacity-50"
              >
                Ajouter comme bibliothèque
              </button>
              <button
                type="button"
                aria-label="Fermer la session temporaire"
                onClick={() => void handleDismissTemporarySession()}
                className="rounded p-1 text-amber-200/80 hover:bg-amber-500/20 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        {(statusBanner || errorMessage || scanProgress) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/80 px-6 py-2.5 text-xs">
            {errorMessage ? (
              <div className="flex items-center gap-2">
                <p role="alert" className="text-rose-400">
                  {errorMessage}
                </p>
                <button
                  type="button"
                  aria-label="Fermer le message"
                  onClick={() => setErrorMessage(null)}
                  className="rounded p-0.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : statusBanner ? (
              <div className="flex items-center gap-2">
                <p className="text-emerald-400">{statusBanner}</p>
                <button
                  type="button"
                  aria-label="Fermer le message"
                  onClick={() => setStatusBanner(null)}
                  className="rounded p-0.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <span />
            )}
            {scanProgress && (
              <p
                role="status"
                className="inline-flex items-center gap-1.5 text-zinc-400"
              >
                <RefreshCw className="h-3 w-3 animate-spin text-rose-400" aria-hidden="true" />
                Indexation de « {scanProgress.libraryName} » ({scanProgress.scannedDirs} /{" "}
                {scanProgress.totalDirs} dossiers)…
              </p>
            )}
          </div>
        )}

        {clipboard && currentFolder && (
          <div className="flex items-center justify-between gap-3 border-b border-rose-500/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-200">
            <span>
              Presse-papiers :{" "}
              <strong>
                {clipboard.mode === "move" ? "Couper" : "Copier"} « {clipboard.folderName} »
              </strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePasteIntoFolder(currentFolder)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-2.5 py-1 font-medium text-white hover:bg-rose-500 disabled:opacity-40"
              >
                <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                Coller dans « {currentFolder.name} »
              </button>
              <button
                type="button"
                onClick={() => setClipboard(null)}
                className="rounded-lg border border-rose-500/40 px-2 py-1 text-rose-200 hover:bg-rose-500/20"
              >
                Annuler
              </button>
            </div>
          </div>
        )}

        {!homeOpen && !seriesOpen && !statsOpen && !duplicatesOpen && folders.length > 0 && (
          <ExplorerToolbar
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            parentFolder={parentFolder}
            breadcrumb={breadcrumb}
            searchQuery={searchQuery}
            searchInputRef={searchInputRef}
            sortMode={sortMode}
            sortDirection={sortDirection}
            favoritesOnly={favoritesOnly}
            favoritesCount={favoritesInLibraryCount}
            onToggleFavoritesOnly={handleToggleFavoritesOnly}
            unreadOnly={unreadOnly}
            onToggleUnreadOnly={() => setUnreadOnly((prev) => !prev)}
            availableTags={availableTags}
            selectedTag={selectedTag}
            onSelectTag={setSelectedTag}
            onOpenRandomFolder={handleOpenFilteredRandomFolder}
            canOpenRandom={
              visibleFolders.length > 0 || folderIndex.allNonRoot.length > 0
            }
            folderViewMode={appSettings.folderViewMode}
            onFolderViewModeChange={handleFolderViewModeChange}
            thumbnailScale={
              visibleFolders.length === 0 && images.length > 0
                ? (thumbnailScales.images ?? DEFAULT_THUMB_SCALE)
                : (thumbnailScales[appSettings.folderViewMode] ??
                  DEFAULT_THUMB_SCALE)
            }
            onThumbnailScaleChange={
              visibleFolders.length === 0 && images.length > 0
                ? (scale) => handleThumbnailScaleChange("images", scale)
                : appSettings.folderViewMode !== "list" &&
                    appSettings.folderViewMode !== "compact-folders"
                  ? (scale) =>
                      handleThumbnailScaleChange(
                        appSettings.folderViewMode,
                        scale,
                      )
                  : undefined
            }
            onHistoryBack={handleHistoryBack}
            onHistoryForward={handleHistoryForward}
            onOpenFolder={handleOpenFolder}
            onSearchChange={setSearchQuery}
            onClearSearch={handleClearSearch}
            onSortModeChange={setSortMode}
            onToggleSortDirection={handleToggleSortDirection}
            combinedFilter={combinedFilter}
            onCombinedFilterChange={handleCombinedFilterChange}
            onSaveFilter={handleSaveFilter}
          />
        )}

        {!homeOpen && !seriesOpen && !statsOpen && !duplicatesOpen && currentFolder && currentFolder.parentId !== null && (
          <FolderMetadataBar
            folderName={currentFolder.name}
            rating={metadataByFolder[currentFolder.id]?.rating}
            tags={metadataByFolder[currentFolder.id]?.tags ?? []}
            tagColors={tagColors}
            comicInfo={currentComicInfo}
            onChangeRating={(r) => void handleSetCurrentFolderRating(r)}
            onAddTag={(tag, color) => void handleAddCurrentFolderTag(tag, color)}
            onRemoveTag={(tag) => void handleRemoveCurrentFolderTag(tag)}
          />
        )}

        <div className="flex flex-1 flex-col overflow-hidden">
          {homeOpen ? (
            <HomeView
              dashboard={homeDashboard}
              onResumeFolder={handleResumeFromHome}
              onOpenFolder={handleOpenFolderFromHome}
              onClose={() => setHomeOpen(false)}
            />
          ) : seriesOpen ? (
            <SeriesView
              seriesList={seriesList}
              onOpenNextChapter={handleOpenNextChapterFromSeries}
              onOpenSeriesFolder={handleOpenSeriesFolder}
              onMarkSeriesReadStatus={(s, markRead) =>
                void handleMarkSeriesReadStatus(s, markRead)
              }
              undoBatch={seriesUndoBatch}
              onUndoReadStatus={() => void handleUndoReadStatus()}
              onDismissUndo={() => setSeriesUndoBatch(null)}
            />
          ) : duplicatesOpen ? (
            <Suspense fallback={null}>
              <DuplicatesView
                groups={duplicateGroups}
                scanning={duplicatesScanning}
                scopeAllLibraries={duplicatesAllLibs}
                onToggleScope={handleToggleDuplicatesScope}
                onRescan={() => void runDuplicateScan(duplicatesAllLibs)}
                onOpenItem={handleOpenDuplicateItem}
                onConfirmTrashItem={(item) => void handleTrashDuplicateItem(item)}
                onClose={() => setDuplicatesOpen(false)}
              />
            </Suspense>
          ) : statsOpen && readingStats ? (
            <Suspense fallback={null}>
              <StatsView
                stats={readingStats}
                onClearStats={handleClearReadingStats}
                onClose={() => setStatsOpen(false)}
              />
            </Suspense>
          ) : folders.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center text-zinc-500">
              <FolderOpen
                className="mb-3 h-10 w-10 text-zinc-700"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-zinc-300">
                Prêt à indexer tes dossiers de lecture
              </p>
              <p className="mt-1 max-w-md text-xs text-zinc-500">
                Sélectionne un dossier racine contenant tes chapitres PNG, JPEG, WebP, AVIF ou GIFs animés.
              </p>
            </div>
          ) : (
            <>
              {(visibleFolders.length > 0 || isSearching || hasActiveGlobalFilter) && (
                <section
                  aria-label="Dossiers indexés"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <div className="flex items-center justify-between px-6 pt-4">
                    <h2 className="text-sm font-semibold tracking-wide text-zinc-300">
                      {favoritesOnly && !unreadOnly && selectedTag === null && !hasActiveFolderFilter(combinedFilter)
                        ? `Favoris (${visibleFolders.length})`
                        : hasActiveGlobalFilter
                          ? `Résultats filtrés (${visibleFolders.length})`
                          : isSearching
                            ? `Résultats pour « ${searchQuery.trim()} » (${visibleFolders.length})`
                            : `${currentFolder?.name ?? "Dossiers"} · ${visibleFolders.length} ${visibleFolders.length > 1 ? "dossiers" : "dossier"}`}
                    </h2>
                  </div>

                  {visibleFolders.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-xs text-zinc-500">
                      {favoritesOnly && !unreadOnly && selectedTag === null && !hasActiveFolderFilter(combinedFilter)
                        ? "Aucun dossier favori dans cette bibliothèque."
                        : hasActiveGlobalFilter
                          ? "Aucun dossier ne correspond aux filtres actifs."
                          : `Aucun dossier ne correspond à « ${searchQuery.trim()} ».`}
                    </div>
                  ) : (
                    <div className="min-h-0 flex-1">
                      <VirtualizedFolderGrid
                        folders={visibleFolders}
                        selectedFolderId={currentFolder?.id ?? null}
                        selectedFolderIds={folderSelection.selectedIds}
                        showRelativePath={isSearching || hasActiveGlobalFilter}
                        progressByFolder={progressByFolder}
                        favoriteIds={favoriteIds}
                        newFolderIds={currentLibraryNewFolderIds}
                        missingChaptersByFolder={missingChaptersByFolder}
                        mosaicCoversByFolder={mosaicCoversByFolder}
                        gridDensity={appSettings.gridDensity}
                        viewMode={appSettings.folderViewMode}
                        thumbnailScale={
                          thumbnailScales[appSettings.folderViewMode] ??
                          DEFAULT_THUMB_SCALE
                        }
                        onThumbnailScaleChange={(scale) =>
                          handleThumbnailScaleChange(
                            appSettings.folderViewMode,
                            scale,
                          )
                        }
                        scrollKey={folderScrollKey}
                        initialScrollTop={initialFolderScrollTop}
                        scrollToIndexRequest={folderScrollToRequest}
                        onScrollTopChange={handleFolderGridScroll}
                        onSelectFolder={handleSelectFolderCard}
                        onClearSelection={handleClearFolderSelection}
                        onOpenFolder={handleOpenFolder}
                        onToggleFavorite={handleToggleFavorite}
                        onFolderContextMenu={handleFolderContextMenu}
                      />
                    </div>
                  )}
                </section>
              )}

              {!isSearching &&
                !favoritesOnly &&
                currentFolder &&
                folderLoadState &&
                folderLoadState.folderId === currentFolder.id &&
                images.length === 0 && (
                  <section
                    role="status"
                    aria-live="polite"
                    data-testid="folder-loading-indicator"
                    className={`flex min-h-0 flex-col gap-4 overflow-hidden px-6 py-4 ${
                      visibleFolders.length > 0
                        ? "h-72 shrink-0 border-t border-zinc-800/80 bg-zinc-900/30"
                        : "flex-1"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <Loader2
                        className="h-4 w-4 shrink-0 animate-spin text-rose-400"
                        aria-hidden="true"
                      />
                      <span className="text-sm font-medium text-zinc-200">
                        Chargement de « {folderLoadState.folderName} »…
                      </span>
                      <span className="text-xs text-zinc-400 tabular-nums">
                        {folderLoadState.loaded} / {folderLoadState.total}{" "}
                        {folderLoadState.total > 1 ? "fichiers chargés" : "fichier chargé"}
                      </span>
                      {folderLoadState.total > 0 && (
                        <div className="h-1.5 w-40 overflow-hidden rounded-full bg-zinc-800">
                          <div
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (folderLoadState.loaded / folderLoadState.total) * 100,
                                ),
                              )}%`,
                            }}
                            className="h-full rounded-full bg-rose-500 transition-[width] duration-150"
                          />
                        </div>
                      )}
                    </div>
                    <div
                      aria-hidden="true"
                      className="grid flex-1 gap-3 overflow-hidden"
                      style={{
                        gridTemplateColumns: "repeat(auto-fill, minmax(152px, 1fr))",
                      }}
                    >
                      {Array.from({
                        length: Math.min(Math.max(folderLoadState.total, 6), 24),
                      }).map((_, idx) => (
                        <div
                          key={idx}
                          className="h-[240px] animate-pulse rounded-lg border border-zinc-800/60 bg-zinc-900/70"
                        />
                      ))}
                    </div>
                  </section>
                )}

              {!isSearching && !favoritesOnly && currentFolder && images.length > 0 && (
                <section
                  aria-label="Images du dossier sélectionné"
                  className={`flex min-h-0 flex-col ${
                    visibleFolders.length > 0
                      ? "h-72 shrink-0 border-t border-zinc-800/80 bg-zinc-900/30"
                      : "flex-1"
                  }`}
                >
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-6 pt-4 pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-zinc-300">
                        Pages de « {currentFolder.name} » ({images.length})
                      </h3>
                      {currentFolder.missingPages &&
                        currentFolder.missingPages.length > 0 && (
                          <span
                            data-testid="chapter-missing-pages-badge"
                            title={`Pages manquantes : ${formatMissingChaptersList(currentFolder.missingPages)}`}
                            className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/40"
                          >
                            {currentFolder.missingPages.length}{" "}
                            {currentFolder.missingPages.length > 1
                              ? "pages manquantes"
                              : "page manquante"}{" "}
                            ({formatMissingChaptersList(currentFolder.missingPages)})
                          </span>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-pressed={favoriteIds.has(currentFolder.id)}
                        onClick={() => handleToggleFavorite(currentFolder)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                          favoriteIds.has(currentFolder.id)
                            ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                            : "border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:text-white"
                        }`}
                      >
                        <Star
                          className="h-3.5 w-3.5"
                          fill={favoriteIds.has(currentFolder.id) ? "currentColor" : "none"}
                          aria-hidden="true"
                        />
                        {favoriteIds.has(currentFolder.id) ? "Favori" : "Ajouter aux favoris"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleCurrentFolderRead()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:text-white"
                      >
                        {currentFolderStatus === "read" ? (
                          <>
                            <CheckCircle2
                              className="h-3.5 w-3.5 text-emerald-400"
                              aria-hidden="true"
                            />
                            Marquer comme non lu
                          </>
                        ) : (
                          <>
                            <Circle
                              className="h-3.5 w-3.5 text-zinc-400"
                              aria-hidden="true"
                            />
                            Marquer comme lu
                          </>
                        )}
                      </button>
                      {imageSelection.selectedIds.size > 0 && canTrashCurrentImages && (
                        <button
                          type="button"
                          onClick={() => {
                            const selected = images.filter((img) =>
                              imageSelection.selectedIds.has(img.id),
                            );
                            if (selected.length > 0) {
                              setTrashImageTargets(selected);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Supprimer ({imageSelection.selectedIds.size})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setViewerPageIndex(currentResumeIndex)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-rose-500"
                      >
                        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        {currentFolderStatus === "in_progress"
                          ? `Reprendre (p. ${currentResumeIndex + 1}/${images.length})`
                          : currentFolderStatus === "read"
                            ? "Relire le chapitre"
                            : "Lire le chapitre"}
                      </button>
                    </div>
                  </div>
                  <div className="min-h-0 flex-1">
                    <VirtualizedImageGrid
                      images={images}
                      gridDensity={appSettings.gridDensity}
                      thumbnailScale={
                        thumbnailScales.images ?? DEFAULT_THUMB_SCALE
                      }
                      onThumbnailScaleChange={(scale) =>
                        handleThumbnailScaleChange("images", scale)
                      }
                      bookmarkedPageIndices={currentBookmarkedPageIndices}
                      resumePageIndex={
                        currentFolderStatus === "in_progress"
                          ? currentResumeIndex
                          : null
                      }
                      selectedImageIds={imageSelection.selectedIds}
                      scrollKey={imageScrollKey}
                      initialScrollTop={initialImageScrollTop}
                      scrollToIndexRequest={imageScrollToRequest}
                      onScrollTopChange={handleImageGridScroll}
                      onSelectImage={handleSelectImageCard}
                      onClearSelection={handleClearImageSelection}
                      onOpenPage={setViewerPageIndex}
                      onQuickCopyImage={onQuickCopyImageClick}
                      onSetFolderCover={(img) =>
                        void handleSetCustomCover(
                          currentFolder.id,
                          img,
                          `« ${currentFolder.name} »`,
                        )
                      }
                      onSetSeriesCover={
                        parentFolder && parentFolder.parentId !== null
                          ? (img) =>
                              void handleSetCustomCover(
                                parentFolder.id,
                                img,
                                `la série « ${parentFolder.name} »`,
                              )
                          : undefined
                      }
                      onTrashImages={
                        canTrashCurrentImages
                          ? handleRequestTrashImages
                          : undefined
                      }
                    />
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </main>

      {contextMenu && (
        <FolderContextMenu
          menu={contextMenu}
          hasClipboard={clipboard !== null}
          selectedCount={
            folderSelection.selectedIds.has(contextMenu.folder.id)
              ? folderSelection.selectedIds.size
              : 1
          }
          onClose={() => setContextMenu(null)}
          onCopy={handleCopyFolder}
          onCut={handleCutFolder}
          onPasteInto={(folder) => void handlePasteIntoFolder(folder)}
          onRename={setRenameTarget}
          onExport={(folder) => void handleExportFolder(folder)}
          onQuickCopy={(folder) => void handleQuickCopyFolder(folder)}
          onAddToQueue={handleAddToReadingQueue}
          onConvertToCbz={(folder) => void handleConvertFolderToCbz(folder)}
          onExtractArchive={(folder) => void handleExtractArchiveFolder(folder)}
          onTrash={handleRequestTrashFromMenu}
        />
      )}

      {renameTarget && (
        <RenameFolderDialog
          folder={renameTarget}
          onCancel={() => setRenameTarget(null)}
          onConfirm={(newName) => void handleConfirmRename(newName)}
        />
      )}

      {trashTargets.length > 0 && (
        <TrashConfirmDialog
          folder={trashTargets[0]}
          extraFolders={trashTargets.slice(1)}
          onCancel={() => setTrashTargets([])}
          onConfirm={() => void handleConfirmTrash()}
        />
      )}

      {trashImageTargets.length > 0 && (
        <TrashImagesConfirmDialog
          images={trashImageTargets}
          onCancel={() => setTrashImageTargets([])}
          onConfirm={() => void handleConfirmTrashImages()}
        />
      )}

      {quickCopyConflict && (
        <QuickCopyConflictDialog
          existingName={quickCopyConflict.existingName}
          onCancel={() => setQuickCopyConflict(null)}
          onConfirm={() => void handleConfirmQuickCopyDuplicate()}
        />
      )}

      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            folders={globalFolders}
            recentFolderIds={recentFolderIds}
            canResumeLastReading={mostRecentProgress !== null}
            onClose={() => setPaletteOpen(false)}
            onSelectFolder={handleSelectGlobalFolder}
            onSelectImage={handleSelectGlobalImage}
            onSearchImages={handleSearchPaletteImages}
            onResumeLastReading={handleResumeLastReading}
            onOpenRandomFolder={handleOpenRandomFolder}
            onAddLibrary={onAddLibraryClick}
            onOpenSettings={handleOpenSettings}
            onChangeDefaultReadingMode={handleChangeDefaultReadingMode}
            onOpenShortcutsHelp={() => setShortcutsOpen(true)}
            savedFilters={savedFilters}
            onApplySavedFilter={handleApplySavedFilter}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsHelpModal
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
            customShortcuts={customShortcuts}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            info={info}
            settings={appSettings}
            cacheStats={cacheStats}
            clearingCache={clearingCache}
            checkingUpdate={checkingUpdate}
            quickCopyDestination={quickCopyDestination}
            onClose={() => setSettingsOpen(false)}
            onUpdateSettings={handleUpdateSettings}
            onResetSettings={handleResetSettings}
            onClearCache={handleClearThumbnailCache}
            onCheckUpdate={onCheckUpdateClick}
            onPickQuickCopyDestination={handlePickQuickCopyDestination}
            onClearQuickCopyDestination={handleClearQuickCopyDestination}
            onExportReadingData={() => void handleExportReadingData()}
            onImportReadingData={() => void handleImportReadingData()}
            backupFeedback={backupFeedback}
            errorMessage={settingsOpen ? errorMessage : null}
            onDismissError={() => setErrorMessage(null)}
            customShortcuts={customShortcuts}
            onUpdateCustomShortcuts={handleUpdateCustomShortcuts}
          />
        </Suspense>
      )}

      {readingQueueOpen && (
        <Suspense fallback={null}>
          <ReadingQueueModal
            items={queuedFolderItems}
            onClose={() => setReadingQueueOpen(false)}
            onStartQueue={handleStartReadingQueue}
            onPlayItem={handlePlayQueuedFolder}
            onMoveItem={handleMoveQueueItem}
            onReorderItem={handleReorderQueueItem}
            onRemoveItem={handleRemoveFromQueue}
            onClearQueue={handleClearReadingQueue}
          />
        </Suspense>
      )}

      {bookmarksOpen && (
        <Suspense fallback={null}>
          <BookmarksModal
            bookmarks={bookmarks}
            onClose={() => setBookmarksOpen(false)}
            onOpenBookmark={handleOpenBookmark}
            onRemoveBookmark={(folderId, pageIndex) =>
              void handleRemoveBookmark(folderId, pageIndex)
            }
          />
        </Suspense>
      )}

      {viewerPageIndex !== null && currentFolder && images.length > 0 && (
        <ImageViewer
          key={currentFolder.id}
          folderName={currentFolder.name}
          images={images}
          initialIndex={viewerPageIndex}
          defaultReadingMode={resolvedViewerDefaults.readingMode}
          defaultReadingDirection={resolvedViewerDefaults.readingDirection}
          defaultFitMode={resolvedViewerDefaults.fitMode}
          defaultIsolateCover={resolvedViewerDefaults.isolateCover}
          defaultScalingFilter={resolvedViewerDefaults.scalingFilter}
          defaultOpenFullscreen={appSettings.openViewerFullscreen}
          clickZonesEnabled={appSettings.clickZonesEnabled ?? true}
          clickZoneWidthPercent={appSettings.clickZoneWidthPercent ?? 30}
          initialWebtoonAutoScrollActive={
            viewerSessionRef.current?.webtoonAutoScrollActive ?? false
          }
          initialWebtoonAutoScrollSpeed={
            viewerSessionRef.current?.webtoonAutoScrollSpeed
          }
          initialWebtoonAutoAdvance={
            viewerSessionRef.current?.webtoonAutoAdvance ?? false
          }
          onSessionChange={handleViewerSessionChange}
          prefetchEnabled={appSettings.prefetchEnabled}
          prefetchBudgetMb={appSettings.prefetchBudgetMb}
          onQuickCopyImage={handleViewerQuickCopyImage}
          customShortcuts={customShortcuts}
          bookmarks={currentFolderBookmarks}
          onToggleBookmark={handleViewerToggleBookmark}
          onUpdateBookmarkNote={handleViewerUpdateBookmarkNote}
          onClose={handleCloseViewer}
          onPageChange={handleActiveViewerPageChange}
          previousChapterName={previousReadableChapter?.name ?? null}
          nextChapterName={
            nextQueuedFolder
              ? `File : ${nextQueuedFolder.name}`
              : (nextReadableChapter?.name ?? null)
          }
          onPreviousChapter={
            previousReadableChapter ? handleViewerPreviousChapter : undefined
          }
          onNextChapter={
            effectiveNextChapter ? handleViewerNextChapter : undefined
          }
        />
      )}
      {quickLook !== null && viewerPageIndex === null && (
        <QuickLookOverlay
          state={quickLook}
          images={images}
          folders={visibleFolders}
          onChangeState={setQuickLook}
          onClose={() => setQuickLook(null)}
        />
      )}
      {perfPanelOpen && (
        <Suspense fallback={null}>
          <PerfDiagnosticsPanel
            metrics={{
              lastFolderOpenMs,
              lastFolderOpenSource,
              lastScanDurationMs,
              folderCount: folders.length,
              currentImageCount: images.length,
              cachedFoldersCount: 0,
            }}
            cacheStats={cacheStats}
            onRefreshCacheStats={() => {
              void getThumbnailCacheStats()
                .then(setCacheStats)
                .catch(() => {});
            }}
            onClose={() => setPerfPanelOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;
