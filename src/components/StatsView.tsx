import { useState } from "react";
import {
  BarChart3,
  BookOpen,
  Calendar,
  Clock,
  Flame,
  Trash2,
  X,
} from "lucide-react";
import {
  formatReadingDuration,
  type PeriodStats,
  type ReadingStatsSummary,
} from "../lib/readingStats";

interface StatsViewProps {
  stats: ReadingStatsSummary;
  onClearStats: () => void;
  onClose?: () => void;
}

function PeriodCard({
  title,
  period,
}: {
  title: string;
  period: PeriodStats;
}) {
  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-4">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span className="font-medium uppercase tracking-wider">{title}</span>
        <Calendar className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
      </div>
      <p className="mt-2 text-2xl font-bold text-white tabular-nums">
        {period.pagesRead}{" "}
        <span className="text-xs font-normal text-zinc-400">
          {period.pagesRead > 1 ? "pages" : "page"}
        </span>
      </p>
      <div className="mt-2 flex items-center gap-3 text-xs text-zinc-400 tabular-nums">
        <span className="inline-flex items-center gap-1">
          <BookOpen className="h-3 w-3 text-indigo-400" aria-hidden="true" />
          {period.chaptersCompleted}{" "}
          {period.chaptersCompleted > 1 ? "chapitres" : "chapitre"}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3 text-emerald-400" aria-hidden="true" />
          {formatReadingDuration(period.durationMs)}
        </span>
      </div>
    </div>
  );
}

export function StatsView({ stats, onClearStats, onClose }: StatsViewProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  const maxDailyPages = Math.max(
    1,
    ...stats.daily30Days.map((point) => point.pagesRead),
  );
  const maxSeriesPages = Math.max(
    1,
    ...stats.topSeries.map((row) => row.pagesRead),
  );
  const approxKb = (stats.approxBytes / 1024).toFixed(1);
  const maxKb = Math.round(stats.maxBytes / 1024);

  return (
    <section
      aria-label="Statistiques de lecture"
      className="flex h-full flex-col overflow-y-auto px-6 py-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-4">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="h-5 w-5 text-emerald-400" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-white">
              Statistiques de lecture
            </h2>
            <p className="text-xs text-zinc-400">
              Suivi 100 % local · 30 derniers jours et cumuls enregistrés
            </p>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer les statistiques"
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Retour
          </button>
        )}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <PeriodCard title="Aujourd'hui" period={stats.today} />
        <PeriodCard title="7 derniers jours" period={stats.week} />
        <PeriodCard title="30 derniers jours" period={stats.month} />

        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-medium uppercase tracking-wider">
              Série en cours
            </span>
            <Flame className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-white tabular-nums">
            {stats.currentStreakDays}{" "}
            <span className="text-xs font-normal text-zinc-400">
              {stats.currentStreakDays > 1 ? "jours" : "jour"}
            </span>
          </p>
          <p className="mt-2 text-xs text-zinc-400 tabular-nums">
            Record : {stats.longestStreakDays}{" "}
            {stats.longestStreakDays > 1 ? "jours" : "jour"} · Total :{" "}
            {stats.total.pagesRead} p.
          </p>
        </div>
      </div>

      <div className="mt-6 rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-200">
            Activité des 30 derniers jours
          </h3>
          <span className="text-xs text-zinc-400 tabular-nums">
            {stats.month.pagesRead} pages · {stats.month.chaptersCompleted}{" "}
            {stats.month.chaptersCompleted > 1 ? "chapitres" : "chapitre"} ·{" "}
            {formatReadingDuration(stats.month.durationMs)}
          </span>
        </div>

        <div
          role="img"
          aria-label={`Activité quotidienne des 30 derniers jours : ${stats.month.pagesRead} pages lues`}
          className="mt-4 flex h-36 items-end gap-1 rounded-lg bg-zinc-950/60 px-2.5 pt-4 pb-2"
        >
          {stats.daily30Days.map((point) => {
            const heightPct =
              point.pagesRead > 0
                ? Math.max(8, Math.round((point.pagesRead / maxDailyPages) * 100))
                : 0;
            return (
              <div
                key={point.day}
                title={`${point.label} : ${point.pagesRead} page(s), ${point.chaptersCompleted} chapitre(s), ${formatReadingDuration(point.durationMs)}`}
                className="flex h-full flex-1 flex-col items-center justify-end"
              >
                <div
                  style={{ height: `${heightPct}%` }}
                  className={`w-full rounded-t transition-all ${
                    point.pagesRead > 0
                      ? "bg-emerald-500/80 hover:bg-emerald-400"
                      : "h-[2px] bg-zinc-800/80"
                  }`}
                />
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[10px] text-zinc-500 tabular-nums">
          <span>{stats.daily30Days[0]?.label}</span>
          <span>{stats.daily30Days[Math.floor(stats.daily30Days.length / 2)]?.label}</span>
          <span>Aujourd&apos;hui</span>
        </div>
      </div>

      <div className="mt-6 rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4">
        <h3 className="text-sm font-semibold text-zinc-200">
          Séries les plus lues
        </h3>
        {stats.topSeries.length === 0 ? (
          <p className="mt-3 text-xs text-zinc-500">
            Aucune lecture enregistrée pour le moment. Ouvre un chapitre dans la
            visionneuse pour démarrer le suivi local.
          </p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {stats.topSeries.map((row) => {
              const widthPct = Math.max(
                4,
                Math.round((row.pagesRead / maxSeriesPages) * 100),
              );
              return (
                <li key={row.seriesName} className="space-y-1">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="truncate font-medium text-zinc-200">
                      {row.seriesName}
                    </span>
                    <span className="shrink-0 text-zinc-400 tabular-nums">
                      {row.pagesRead} p. · {row.chaptersCompleted} ch. ·{" "}
                      {formatReadingDuration(row.durationMs)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      style={{ width: `${widthPct}%` }}
                      className="h-full rounded-full bg-rose-500/80"
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800/60 bg-zinc-950/40 px-4 py-3 text-xs text-zinc-400">
        <span className="tabular-nums">
          Journal local : {stats.entryCount} / {stats.maxEntries} entrées (
          {approxKb} / {maxKb} Ko)
        </span>
        {!confirmClear ? (
          <button
            type="button"
            disabled={stats.entryCount === 0}
            onClick={() => setConfirmClear(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-2.5 py-1 text-zinc-300 transition-colors hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Réinitialiser les statistiques
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-rose-300">Effacer tout l&apos;historique ?</span>
            <button
              type="button"
              onClick={() => {
                onClearStats();
                setConfirmClear(false);
              }}
              className="rounded-lg bg-rose-600 px-2.5 py-1 font-medium text-white hover:bg-rose-500"
            >
              Confirmer
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="rounded-lg border border-zinc-700 px-2.5 py-1 text-zinc-300 hover:text-white"
            >
              Annuler
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
