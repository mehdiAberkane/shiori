import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpZA,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Circle,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { FolderTree } from "./components/FolderTree";
import { ImageViewer } from "./components/ImageViewer";
import { VirtualizedFolderGrid } from "./components/VirtualizedFolderGrid";
import { VirtualizedImageGrid } from "./components/VirtualizedImageGrid";
import {
  type FolderSortMode,
  type SortDirection,
  buildFolderIndex,
  getBreadcrumb,
  getVisibleFolders,
} from "./lib/explorer";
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
  findAdjacentReadableFolder,
  getFolderReadingStatus,
  getResumePageIndex,
} from "./lib/readingProgress";
import {
  type AppInfo,
  type FolderEntry,
  type ImageEntry,
  type LibrarySummary,
  type ReadingProgress,
  type ScanProgressEvent,
  addLibrary,
  getAppInfo,
  listFolderImages,
  listLibraries,
  listLibraryFolders,
  listReadingProgress,
  removeLibrary,
  rescanLibrary,
  setFolderReadStatus,
  subscribeScanEvents,
  updateReadingProgress,
} from "./services/backend";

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
  const [viewerPageIndex, setViewerPageIndex] = useState<number | null>(null);
  const [progressByFolder, setProgressByFolder] = useState<
    Record<string, ReadingProgress>
  >({});
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<FolderSortMode>("natural");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const folderHistoryRef = useRef<FolderHistoryState>(folderHistory);
  const folderRequestSeqRef = useRef(0);
  const libraryRequestSeqRef = useRef(0);
  const selectedLibraryIdRef = useRef<string | null>(selectedLibraryId);
  const currentFolderIdRef = useRef<string | null>(currentFolderId);
  const foldersCountRef = useRef<number>(folders.length);
  const pendingProgressRef = useRef<{
    folderId: string;
    pageIndex: number;
    totalPages: number;
  } | null>(null);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPendingProgress = useCallback(() => {
    if (progressTimerRef.current !== null) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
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
    ).catch(() => {
      // Non-blocking background persistence
    });
  }, []);

  useEffect(() => () => flushPendingProgress(), [flushPendingProgress]);

  useEffect(() => {
    selectedLibraryIdRef.current = selectedLibraryId;
  }, [selectedLibraryId]);

  useEffect(() => {
    currentFolderIdRef.current = currentFolderId;
  }, [currentFolderId]);

  useEffect(() => {
    foldersCountRef.current = folders.length;
  }, [folders.length]);

  const commitFolderHistory = useCallback((next: FolderHistoryState) => {
    folderHistoryRef.current = next;
    setFolderHistory(next);
  }, []);

  const folderIndex = useMemo(() => buildFolderIndex(folders), [folders]);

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

  const visibleFolders = useMemo(
    () =>
      getVisibleFolders(
        folderIndex,
        currentFolder?.id ?? null,
        searchQuery,
        sortMode,
        sortDirection,
      ),
    [folderIndex, currentFolder, searchQuery, sortMode, sortDirection],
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
      const completed = pageIndex + 1 >= totalPages;
      const optimistic: ReadingProgress = {
        folderId,
        lastPageIndex: pageIndex,
        totalPages,
        completed,
        updatedAtMs: Date.now(),
      };
      setProgressByFolder((prev) => {
        const existing = prev[folderId];
        if (
          existing &&
          existing.lastPageIndex === optimistic.lastPageIndex &&
          existing.totalPages === optimistic.totalPages &&
          existing.completed === optimistic.completed
        ) {
          return prev;
        }
        return { ...prev, [folderId]: optimistic };
      });

      pendingProgressRef.current = { folderId, pageIndex, totalPages };
      if (progressTimerRef.current !== null) {
        clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = setTimeout(() => {
        flushPendingProgress();
      }, 1500);
    },
    [flushPendingProgress],
  );

  const handleCloseViewer = useCallback(() => {
    flushPendingProgress();
    setViewerPageIndex(null);
  }, [flushPendingProgress]);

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

  const openChapterInViewer = useCallback(
    async (targetFolder: FolderEntry, startAtEnd = false) => {
      flushPendingProgress();
      const requestSeq = ++folderRequestSeqRef.current;
      setErrorMessage(null);

      try {
        const nextImages = await listFolderImages(targetFolder.id);
        if (requestSeq !== folderRequestSeqRef.current) {
          return;
        }
        setCurrentFolderId(targetFolder.id);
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
          setViewerPageIndex(null);
        }
      } catch (err: unknown) {
        if (requestSeq !== folderRequestSeqRef.current) {
          return;
        }
        setErrorMessage(String(err));
        setViewerPageIndex(null);
      }
    },
    [commitFolderHistory, flushPendingProgress, folderIndex, progressByFolder],
  );

  const openFolderById = useCallback(
    async (
      folder: FolderEntry,
      indexOverride = folderIndex,
      options?: { recordHistory?: boolean },
    ) => {
      const requestSeq = ++folderRequestSeqRef.current;
      setErrorMessage(null);
      setCurrentFolderId(folder.id);
      if (options?.recordHistory !== false) {
        commitFolderHistory(
          pushFolderHistory(folderHistoryRef.current, folder.id),
        );
      }
      setViewerPageIndex(null);
      setSearchQuery("");
      setImages([]);

      const trail = getBreadcrumb(indexOverride, folder.id);
      setExpandedIds((prev) => {
        const next = new Set(prev);
        for (const item of trail) {
          next.add(item.id);
        }
        return next;
      });

      if (folder.imageCount > 0) {
        try {
          const nextImages = await listFolderImages(folder.id);
          if (requestSeq !== folderRequestSeqRef.current) {
            return;
          }
          setImages(nextImages);
        } catch (err: unknown) {
          if (requestSeq !== folderRequestSeqRef.current) {
            return;
          }
          setErrorMessage(String(err));
        }
      }
    },
    [commitFolderHistory, folderIndex],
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
      setViewerPageIndex(null);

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
    [commitFolderHistory],
  );

  useEffect(() => {
    let active = true;
    void Promise.all([getAppInfo(), listLibraries(), listReadingProgress()])
      .then(async ([appData, libs, savedProgress]) => {
        if (!active) return;
        setInfo(appData);
        setLibraries(libs);
        setProgressByFolder(savedProgress);
        if (libs.length > 0) {
          setSelectedLibraryId(libs[0].id);
          await loadLibraryDetails(libs[0].id);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setErrorMessage(String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [loadLibraryDetails]);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    void subscribeScanEvents({
      onProgress: (event) => {
        if (active) {
          setScanProgress(event);
        }
      },
      onDone: (event) => {
        if (!active) return;
        setScanProgress((prev) =>
          prev?.libraryId === event.libraryId ? null : prev,
        );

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
              const reqSeq = ++folderRequestSeqRef.current;
              const nextImages = await listFolderImages(resolvedFolder.id);
              if (active && reqSeq === folderRequestSeqRef.current) {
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
  }, [commitFolderHistory]);

  useEffect(() => {
    if (viewerPageIndex !== null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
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

      if (event.key === "Backspace" && currentFolder?.parentId) {
        const parent = folderIndex.byId.get(currentFolder.parentId);
        if (parent) {
          event.preventDefault();
          void openFolderById(parent);
        }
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
    currentFolder,
    folderIndex,
    handleHistoryBack,
    handleHistoryForward,
    openFolderById,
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
          setViewerPageIndex(null);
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

    window.addEventListener("mousedown", blockBrowserHistoryButtons);
    window.addEventListener("auxclick", blockBrowserHistoryButtons);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousedown", blockBrowserHistoryButtons);
      window.removeEventListener("auxclick", blockBrowserHistoryButtons);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [handleHistoryBack, handleHistoryForward, viewerPageIndex]);

  const handleSelectLibrary = async (libraryId: string) => {
    setErrorMessage(null);
    setSelectedLibraryId(libraryId);
    try {
      await loadLibraryDetails(libraryId);
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  };

  const handleToggleExpand = (folderId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const handleAddLibrary = async () => {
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
        `Bibliothèque « ${result.library.name} » indexée en ${result.scanDurationMs} ms (${result.library.imageCount} images, ${result.thumbnailsWarmed} miniatures WebP prêtes).`,
      );
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRescan = async (libraryId: string) => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const result = await rescanLibrary(libraryId);
      const updatedLibs = await listLibraries();
      setLibraries(updatedLibs);
      if (selectedLibraryId === libraryId) {
        await loadLibraryDetails(libraryId);
      }
      setStatusBanner(
        `Index actualisé en ${result.scanDurationMs} ms (${result.library.imageCount} images).`,
      );
    } catch (err: unknown) {
      setErrorMessage(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveLibrary = async (libraryId: string) => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const remaining = await removeLibrary(libraryId);
      setLibraries(remaining);
      if (selectedLibraryId === libraryId) {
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
  };

  const isSearching = searchQuery.trim().length > 0;
  const parentFolder = currentFolder?.parentId
    ? (folderIndex.byId.get(currentFolder.parentId) ?? null)
    : null;

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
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
            onClick={() => void handleAddLibrary()}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-rose-500 disabled:opacity-50"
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
                    className={`rounded-xl border p-3 transition ${
                      isSelected
                        ? "border-rose-500/50 bg-rose-500/10"
                        : "border-zinc-800/80 bg-zinc-900/70 hover:border-zinc-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSelectLibrary(lib.id)}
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
                          onClick={() => void handleRescan(lib.id)}
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`Retirer ${lib.name}`}
                          onClick={() => void handleRemoveLibrary(lib.id)}
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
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
                currentFolderId={currentFolder?.id ?? null}
                expandedIds={expandedIds}
                onToggleExpand={handleToggleExpand}
                onSelectFolder={(folder) => void openFolderById(folder)}
              />
            </div>
          )}
        </div>
      </aside>

      <main className="flex flex-1 flex-col overflow-hidden">
        {(statusBanner || errorMessage || scanProgress) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/80 px-6 py-2.5 text-xs">
            {errorMessage ? (
              <p role="alert" className="text-rose-400">
                {errorMessage}
              </p>
            ) : statusBanner ? (
              <p className="text-emerald-400">{statusBanner}</p>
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

        {folders.length > 0 && (
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-900/40 px-6 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!canGoBack}
                  aria-label="Précédent"
                  title="Précédent (Alt+← ou bouton souris)"
                  onClick={handleHistoryBack}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:opacity-35"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!canGoForward}
                  aria-label="Suivant"
                  title="Suivant (Alt+→ ou bouton souris)"
                  onClick={handleHistoryForward}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:opacity-35"
                >
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!parentFolder}
                  aria-label="Dossier parent"
                  title="Dossier parent (Retour arrière)"
                  onClick={() => parentFolder && void openFolderById(parentFolder)}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:opacity-35"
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
                          onClick={() => void openFolderById(crumb)}
                          className={`max-w-[200px] truncate rounded px-1.5 py-0.5 transition ${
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
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher un dossier… (Ctrl+F)"
                  aria-label="Rechercher un dossier"
                  className="w-64 rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pr-7 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500/60 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Effacer la recherche"
                    onClick={() => setSearchQuery("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <select
                aria-label="Trier les dossiers"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as FolderSortMode)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-rose-500/60 focus:outline-none"
              >
                <option value="natural">Tri naturel</option>
                <option value="pages">Nombre de pages</option>
                <option value="subfolders">Sous-dossiers</option>
              </select>

              <button
                type="button"
                aria-label={
                  sortDirection === "asc"
                    ? "Ordre croissant (inverser)"
                    : "Ordre décroissant (inverser)"
                }
                onClick={() =>
                  setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"))
                }
                className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white"
              >
                {sortDirection === "asc" ? (
                  <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ArrowUpZA className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </header>
        )}

        <div className="flex flex-1 flex-col overflow-hidden">
          {folders.length === 0 ? (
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
              {(visibleFolders.length > 0 || isSearching) && (
                <section
                  aria-label="Dossiers indexés"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <div className="flex items-center justify-between px-6 pt-4">
                    <h2 className="text-sm font-semibold tracking-wide text-zinc-300">
                      {isSearching
                        ? `Résultats pour « ${searchQuery.trim()} » (${visibleFolders.length})`
                        : `${currentFolder?.name ?? "Dossiers"} · ${visibleFolders.length} ${visibleFolders.length > 1 ? "dossiers" : "dossier"}`}
                    </h2>
                  </div>

                  {visibleFolders.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-xs text-zinc-500">
                      Aucun dossier ne correspond à « {searchQuery.trim()} ».
                    </div>
                  ) : (
                    <div className="min-h-0 flex-1">
                      <VirtualizedFolderGrid
                        folders={visibleFolders}
                        selectedFolderId={currentFolder?.id ?? null}
                        showRelativePath={isSearching}
                        progressByFolder={progressByFolder}
                        onOpenFolder={(folder) => void openFolderById(folder)}
                      />
                    </div>
                  )}
                </section>
              )}

              {!isSearching && currentFolder && images.length > 0 && (
                <section
                  aria-label="Images du dossier sélectionné"
                  className={`flex min-h-0 flex-col ${
                    visibleFolders.length > 0
                      ? "h-72 shrink-0 border-t border-zinc-800/80 bg-zinc-900/30"
                      : "flex-1"
                  }`}
                >
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-6 pt-4 pb-3">
                    <h3 className="text-sm font-semibold text-zinc-300">
                      Pages de « {currentFolder.name} » ({images.length})
                    </h3>
                    <div className="flex items-center gap-2">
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
                      onOpenPage={setViewerPageIndex}
                    />
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </main>

      {viewerPageIndex !== null && currentFolder && images.length > 0 && (
        <ImageViewer
          key={currentFolder.id}
          folderName={currentFolder.name}
          images={images}
          initialIndex={viewerPageIndex}
          onClose={handleCloseViewer}
          onPageChange={(pageIndex, totalPages) =>
            handleViewerPageChange(currentFolder.id, pageIndex, totalPages)
          }
          previousChapterName={previousReadableChapter?.name ?? null}
          nextChapterName={nextReadableChapter?.name ?? null}
          onPreviousChapter={
            previousReadableChapter
              ? () => void openChapterInViewer(previousReadableChapter, true)
              : undefined
          }
          onNextChapter={
            nextReadableChapter
              ? () => void openChapterInViewer(nextReadableChapter, false)
              : undefined
          }
        />
      )}
    </div>
  );
}

export default App;
