import { BookOpen, Clock, FastForward, Sparkles, X } from "lucide-react";
import type { HomeDashboardData } from "../lib/homeDashboard";
import { getThumbnailUrl } from "../services/backend";
import type { FolderEntry } from "../types/catalog";

interface HomeViewProps {
  dashboard: HomeDashboardData;
  onResumeFolder: (folder: FolderEntry, pageIndex: number) => void;
  onOpenFolder: (folder: FolderEntry) => void;
  onClose: () => void;
}

export function HomeView({
  dashboard,
  onResumeFolder,
  onOpenFolder,
  onClose,
}: HomeViewProps) {
  const isEmpty =
    dashboard.continueReading.length === 0 &&
    dashboard.recentlyAdded.length === 0 &&
    dashboard.recentlyRead.length === 0;

  return (
    <section
      aria-label="Accueil Shiori"
      className="flex-1 overflow-y-auto px-6 py-6"
    >
      <div className="mb-6 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Accueil</h2>
          <p className="text-xs text-zinc-400">
            Reprends ta lecture en un clic ou découvre les derniers ajouts (Alt+H)
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          Retour à l&apos;explorateur
        </button>
      </div>

      {isEmpty ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-zinc-800/80 bg-zinc-900/40 py-16 text-center">
          <BookOpen className="mb-3 h-9 w-9 text-zinc-700" aria-hidden="true" />
          <p className="text-sm font-medium text-zinc-300">
            Aucune lecture ou bibliothèque disponible
          </p>
          <p className="mt-1 max-w-sm text-xs text-zinc-500">
            Ajoute un dossier racine ou ouvre un chapitre pour voir apparaître tes lectures en cours ici.
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          <div>
            <div className="mb-3 flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-zinc-100">
                Reprendre la lecture
              </h3>
            </div>
            {dashboard.continueReading.length === 0 ? (
              <p className="rounded-xl border border-zinc-800/70 bg-zinc-900/30 px-4 py-6 text-xs text-zinc-500">
                Aucune lecture en cours. Ouvre un chapitre pour reprendre automatiquement à la bonne page.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {dashboard.continueReading.map((item) => (
                  <div
                    key={item.folder.id}
                    className="flex flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/60 transition-colors hover:border-rose-500/60"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onResumeFolder(item.folder, item.resumePageIndex)
                      }
                      className="flex flex-1 items-center gap-3 p-3 text-left"
                    >
                      <div className="h-20 w-14 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                        {item.folder.coverImageId && (
                          <img
                            src={getThumbnailUrl(
                              item.folder.coverImageId,
                              "compact",
                            )}
                            alt={item.folder.name}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-white">
                          {item.folder.name}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                          {item.folder.relativePath}
                        </p>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div
                            className="h-full bg-rose-500"
                            style={{ width: `${item.percent}%` }}
                          />
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-400 tabular-nums">
                          Page {item.resumePageIndex + 1} /{" "}
                          {item.folder.imageCount} ({item.percent}%)
                        </p>
                      </div>
                    </button>

                    {item.nextUnreadChapter && (
                      <div className="border-t border-zinc-800/80 px-3 py-2">
                        <button
                          type="button"
                          onClick={() =>
                            onResumeFolder(item.nextUnreadChapter!, 0)
                          }
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-800/80 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:bg-rose-600 hover:text-white"
                        >
                          <FastForward
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          Chapitre suivant non lu :{" "}
                          {item.nextUnreadChapter.name}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {dashboard.recentlyAdded.length > 0 && (
            <div>
              <div className="mb-3 flex items-center gap-2">
                <Sparkles
                  className="h-4 w-4 text-amber-400"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-zinc-100">
                  Récemment ajoutés
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {dashboard.recentlyAdded.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => onOpenFolder(folder)}
                    className="group flex flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/60 text-left transition-colors hover:border-amber-500/60"
                  >
                    <div className="aspect-[2/3] w-full overflow-hidden bg-zinc-950">
                      {folder.coverImageId && (
                        <img
                          src={getThumbnailUrl(folder.coverImageId, "grid")}
                          alt={folder.name}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                        />
                      )}
                    </div>
                    <div className="p-2.5">
                      <p className="truncate text-xs font-medium text-zinc-100">
                        {folder.name}
                      </p>
                      <p className="mt-0.5 text-[11px] text-zinc-500">
                        {folder.imageCount}{" "}
                        {folder.imageCount > 1 ? "pages" : "page"}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {dashboard.recentlyRead.length > 0 && (
            <div>
              <div className="mb-3 flex items-center gap-2">
                <Clock
                  className="h-4 w-4 text-emerald-400"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-zinc-100">
                  Récemment lus
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {dashboard.recentlyRead.map(({ folder, progress }) => (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() =>
                      onResumeFolder(
                        folder,
                        progress.completed ? 0 : progress.lastPageIndex,
                      )
                    }
                    className="group flex flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/60 text-left transition-colors hover:border-emerald-500/60"
                  >
                    <div className="aspect-[2/3] w-full overflow-hidden bg-zinc-950">
                      {folder.coverImageId && (
                        <img
                          src={getThumbnailUrl(folder.coverImageId, "grid")}
                          alt={folder.name}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                        />
                      )}
                    </div>
                    <div className="p-2.5">
                      <p className="truncate text-xs font-medium text-zinc-100">
                        {folder.name}
                      </p>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        {progress.completed
                          ? "Terminé"
                          : `Page ${progress.lastPageIndex + 1}/${folder.imageCount}`}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
