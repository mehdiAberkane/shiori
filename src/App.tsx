import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookMarked,
  Film,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  type AppInfo,
  type FolderEntry,
  type ImageEntry,
  type LibrarySummary,
  addLibrary,
  getAppInfo,
  getThumbnailUrl,
  listFolderImages,
  listLibraries,
  listLibraryFolders,
  removeLibrary,
  rescanLibrary,
} from "./services/backend";

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [libraries, setLibraries] = useState<LibrarySummary[]>([]);
  const [selectedLibraryId, setSelectedLibraryId] = useState<string | null>(null);
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [images, setImages] = useState<ImageEntry[]>([]);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadLibraryDetails = useCallback(async (libraryId: string) => {
    const nextFolders = await listLibraryFolders(libraryId);
    setFolders(nextFolders);
    const firstWithImages =
      nextFolders.find((f) => f.imageCount > 0) ?? nextFolders[0] ?? null;
    setSelectedFolderId(firstWithImages?.id ?? null);
    if (firstWithImages) {
      const nextImages = await listFolderImages(firstWithImages.id);
      setImages(nextImages);
    } else {
      setImages([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([getAppInfo(), listLibraries()])
      .then(async ([appData, libs]) => {
        if (!active) return;
        setInfo(appData);
        setLibraries(libs);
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

  const handleSelectLibrary = async (libraryId: string) => {
    setErrorMessage(null);
    setSelectedLibraryId(libraryId);
    try {
      await loadLibraryDetails(libraryId);
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
  };

  const handleSelectFolder = async (folderId: string) => {
    setErrorMessage(null);
    setSelectedFolderId(folderId);
    try {
      const nextImages = await listFolderImages(folderId);
      setImages(nextImages);
    } catch (err: unknown) {
      setErrorMessage(String(err));
    }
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
      setFolders(result.folders);
      const firstWithImages =
        result.folders.find((f) => f.imageCount > 0) ?? result.folders[0] ?? null;
      setSelectedFolderId(firstWithImages?.id ?? null);
      if (firstWithImages) {
        setImages(await listFolderImages(firstWithImages.id));
      } else {
        setImages([]);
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
          setFolders([]);
          setSelectedFolderId(null);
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

  const chapterFolders = useMemo(
    () => folders.filter((f) => f.imageCount > 0 || f.relativePath !== ""),
    [folders],
  );

  const selectedFolder = useMemo(
    () => folders.find((f) => f.id === selectedFolderId) ?? null,
    [folders, selectedFolderId],
  );

  return (
    <div className="flex min-h-screen bg-zinc-950 text-zinc-100">
      <aside className="flex w-80 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/50">
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
              <BookMarked className="h-5 w-5" aria-hidden="true" />
            </div>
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

        <div className="flex-1 space-y-2 overflow-y-auto px-3 pb-4">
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
      </aside>

      <main className="flex flex-1 flex-col overflow-hidden">
        {(statusBanner || errorMessage) && (
          <div className="border-b border-zinc-800/80 bg-zinc-900/80 px-6 py-2.5 text-xs">
            {errorMessage ? (
              <p role="alert" className="text-rose-400">
                {errorMessage}
              </p>
            ) : (
              <p className="text-emerald-400">{statusBanner}</p>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-6">
          {chapterFolders.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-zinc-500">
              <FolderOpen className="mb-3 h-10 w-10 text-zinc-700" aria-hidden="true" />
              <p className="text-sm font-medium text-zinc-300">
                Prêt à indexer tes dossiers de lecture
              </p>
              <p className="mt-1 max-w-md text-xs text-zinc-500">
                Sélectionne un dossier racine contenant tes chapitres PNG, JPEG, WebP, AVIF ou GIFs animés.
              </p>
            </div>
          ) : (
            <div className="space-y-8">
              <section aria-label="Dossiers indexés">
                <h2 className="mb-4 text-sm font-semibold tracking-wide text-zinc-300">
                  Dossiers &amp; chapitres indexés ({chapterFolders.length})
                </h2>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {chapterFolders.map((folder) => {
                    const active = folder.id === selectedFolderId;
                    return (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() => void handleSelectFolder(folder.id)}
                        className={`group flex flex-col overflow-hidden rounded-xl border text-left transition ${
                          active
                            ? "border-rose-500 bg-zinc-900 ring-1 ring-rose-500/40"
                            : "border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700"
                        }`}
                      >
                        <div className="aspect-[3/4] w-full overflow-hidden bg-zinc-950">
                          {folder.coverImageId ? (
                            <img
                              src={getThumbnailUrl(folder.coverImageId)}
                              alt={`Couverture de ${folder.name}`}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-zinc-700">
                              <ImageIcon className="h-8 w-8" aria-hidden="true" />
                            </div>
                          )}
                        </div>
                        <div className="p-3">
                          <p className="truncate text-sm font-medium text-zinc-100">
                            {folder.name}
                          </p>
                          <p className="mt-0.5 text-xs text-zinc-400">
                            {folder.imageCount} {folder.imageCount > 1 ? "pages" : "page"}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {selectedFolder && (
                <section aria-label="Images du dossier sélectionné">
                  <h3 className="mb-3 text-sm font-semibold text-zinc-300">
                    Pages de « {selectedFolder.name} » ({images.length})
                  </h3>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                    {images.map((img) => (
                      <div
                        key={img.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/60 px-3 py-2 text-xs"
                      >
                        <span className="truncate font-medium text-zinc-200">
                          {img.name}
                        </span>
                        {img.isAnimatedGif && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                            <Film className="h-3 w-3" aria-hidden="true" />
                            GIF
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
