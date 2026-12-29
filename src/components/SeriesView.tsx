import { memo, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCheck,
  FolderOpen,
  Layers,
  Play,
  RotateCcw,
  Search,
  Undo2,
} from "lucide-react";
import {
  formatMissingChaptersList,
  type ReadStatusUndoBatch,
  type SeriesSummary,
} from "../lib/series";
import { getThumbnailUrl } from "../services/backend";
import type { FolderEntry } from "../types/catalog";

type SeriesFilter =
  | "all"
  | "in_progress"
  | "unread"
  | "completed"
  | "incomplete";

interface SeriesViewProps {
  seriesList: readonly SeriesSummary[];
  onOpenNextChapter: (chapter: FolderEntry) => void;
  onOpenSeriesFolder: (seriesFolder: FolderEntry) => void;
  onMarkSeriesReadStatus: (series: SeriesSummary, markRead: boolean) => void;
  undoBatch: ReadStatusUndoBatch | null;
  onUndoReadStatus: () => void;
  onDismissUndo: () => void;
}

export const SeriesView = memo(function SeriesView({
  seriesList,
  onOpenNextChapter,
  onOpenSeriesFolder,
  onMarkSeriesReadStatus,
  undoBatch,
  onUndoReadStatus,
  onDismissUndo,
}: SeriesViewProps) {
  const [filter, setFilter] = useState<SeriesFilter>("all");
  const [query, setQuery] = useState("");

  const filteredSeries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return seriesList.filter((item) => {
      if (q && !item.folder.name.toLowerCase().includes(q)) {
        return false;
      }
      if (filter === "in_progress") {
        return !item.isCompleted && (item.readCount > 0 || item.inProgressCount > 0);
      }
      if (filter === "unread") {
        return item.readCount === 0 && item.inProgressCount === 0;
      }
      if (filter === "completed") {
        return item.isCompleted;
      }
      if (filter === "incomplete") {
        return item.missingChapters.length > 0;
      }
      return true;
    });
  }, [seriesList, filter, query]);

  return (
    <section
      aria-label="Vue Séries"
      className="flex h-full flex-col gap-5 overflow-y-auto px-6 py-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-100">
            <Layers className="h-5 w-5 text-indigo-400" aria-hidden="true" />
            Séries
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-400">
              {filteredSeries.length}
            </span>
          </h2>
          <p className="text-xs text-zinc-400">
            Suivez votre progression par série et reprenez directement au prochain chapitre non lu.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filtrer les séries…"
              aria-label="Filtrer les séries"
              className="w-48 rounded-lg border border-zinc-800 bg-zinc-900 py-1.5 pr-3 pl-8 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
            {(
              [
                ["all", "Toutes"],
                ["in_progress", "En cours"],
                ["unread", "Non lues"],
                ["completed", "Terminées"],
                ["incomplete", "Incomplètes"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  filter === key
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {undoBatch && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-4 py-2.5 text-xs text-indigo-100"
        >
          <span>{undoBatch.label}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onUndoReadStatus}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white transition-colors hover:bg-indigo-500"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              Annuler
            </button>
            <button
              type="button"
              onClick={onDismissUndo}
              aria-label="Fermer la notification"
              className="rounded-lg px-2 py-1 text-indigo-300 hover:bg-indigo-500/20 hover:text-white"
            >
              Fermer
            </button>
          </div>
        </div>
      )}

      {filteredSeries.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 py-16 text-center">
          <BookOpen className="mb-3 h-10 w-10 text-zinc-600" aria-hidden="true" />
          <p className="text-sm font-medium text-zinc-300">Aucune série correspondante</p>
          <p className="mt-1 text-xs text-zinc-500">
            Organisez vos chapitres dans des dossiers par série pour suivre leur avancement ici.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredSeries.map((series) => {
            const targetChapter = series.nextChapter ?? series.chapters[0];
            return (
              <article
                key={series.folder.id}
                className="group flex flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/70 transition-colors hover:border-indigo-500/50"
              >
                <button
                  type="button"
                  onClick={() => targetChapter && onOpenNextChapter(targetChapter)}
                  className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-950 text-left focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  title={
                    series.nextChapter
                      ? `Lire ${series.nextChapter.name}`
                      : `Relire ${series.folder.name}`
                  }
                >
                  {series.coverImageId ? (
                    <img
                      src={getThumbnailUrl(series.coverImageId)}
                      alt={series.folder.name}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-700">
                      <BookOpen className="h-10 w-10" aria-hidden="true" />
                    </div>
                  )}

                  {series.missingChapters.length > 0 && (
                    <span
                      data-testid="series-missing-badge"
                      title={`Chapitres manquants : ${formatMissingChaptersList(series.missingChapters)}`}
                      className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-full bg-amber-500/95 px-2 py-0.5 text-[11px] font-semibold text-zinc-950 shadow backdrop-blur-sm"
                    >
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      {series.missingChapters.length}{" "}
                      {series.missingChapters.length > 1
                        ? "manquants"
                        : "manquant"}
                    </span>
                  )}

                  <span
                    className={`absolute top-2.5 right-2.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold shadow backdrop-blur-sm ${
                      series.isCompleted
                        ? "bg-emerald-600/90 text-white"
                        : "bg-zinc-950/85 text-zinc-100"
                    }`}
                  >
                    {series.readCount} / {series.totalChapters}
                  </span>

                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-3 pt-8">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-300">
                      <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                      <span className="truncate">
                        {series.nextChapter
                          ? `Prochain : ${series.nextChapter.name}`
                          : "Série terminée"}
                      </span>
                    </div>
                  </div>
                </button>

                <div className="flex flex-1 flex-col gap-2.5 p-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-zinc-100">
                      {series.folder.name}
                    </h3>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className={`h-full rounded-full transition-all ${
                          series.isCompleted ? "bg-emerald-500" : "bg-indigo-500"
                        }`}
                        style={{ width: `${series.progressPercent}%` }}
                      />
                    </div>
                    {series.missingChapters.length > 0 && (
                      <p
                        data-testid="series-missing-list"
                        title={`Chapitres manquants : ${formatMissingChaptersList(series.missingChapters)}`}
                        className="mt-1.5 flex items-center gap-1 truncate text-[11px] font-medium text-amber-300"
                      >
                        <AlertTriangle
                          className="h-3 w-3 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          Manquants :{" "}
                          {formatMissingChaptersList(series.missingChapters)}
                        </span>
                      </p>
                    )}
                  </div>

                  <div className="mt-auto flex items-center justify-between gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenSeriesFolder(series.folder)}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
                    >
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      Chapitres
                    </button>

                    {series.isCompleted ? (
                      <button
                        type="button"
                        onClick={() => onMarkSeriesReadStatus(series, false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-amber-500/50 hover:text-amber-200"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        Marquer non lue
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onMarkSeriesReadStatus(series, true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-emerald-500/50 hover:text-emerald-200"
                      >
                        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        Tout marquer lu
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
});
