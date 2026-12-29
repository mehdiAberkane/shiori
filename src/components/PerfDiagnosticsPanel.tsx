import { Activity, RefreshCw, X } from "lucide-react";
import type { ThumbnailCacheStats } from "../types/catalog";

export interface PerfDiagnosticsMetrics {
  lastFolderOpenMs: number | null;
  lastFolderOpenSource: "cache" | "ipc" | null;
  lastScanDurationMs: number | null;
  folderCount: number;
  currentImageCount: number;
  cachedFoldersCount: number;
}

interface PerfDiagnosticsPanelProps {
  metrics: PerfDiagnosticsMetrics;
  cacheStats: ThumbnailCacheStats | null;
  onRefreshCacheStats: () => void;
  onClose: () => void;
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

/**
 * Local-only performance diagnostics overlay (hidden by default, toggled via Ctrl+Shift+D).
 * Never displays file paths or library names (SHI-164).
 */
export function PerfDiagnosticsPanel({
  metrics,
  cacheStats,
  onRefreshCacheStats,
  onClose,
}: PerfDiagnosticsPanelProps) {
  return (
    <aside
      data-testid="perf-diagnostics-panel"
      aria-label="Diagnostic des performances"
      className="fixed right-4 bottom-4 z-50 w-80 rounded-xl border border-zinc-700/90 bg-zinc-950/95 p-3.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-md"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-zinc-800 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
          <Activity className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
          <span>Diagnostic performances</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefreshCacheStats}
            title="Rafraîchir les métriques du cache"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panneau de diagnostic"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <dl className="space-y-1.5 tabular-nums">
        <div className="flex items-center justify-between">
          <dt className="text-zinc-400">Dernière ouverture dossier</dt>
          <dd className="font-medium text-zinc-100">
            {metrics.lastFolderOpenMs !== null
              ? `${metrics.lastFolderOpenMs.toFixed(1)} ms (${
                  metrics.lastFolderOpenSource === "cache" ? "cache LRU" : "IPC"
                })`
              : "—"}
          </dd>
        </div>
        <div className="flex items-center justify-between">
          <dt className="text-zinc-400">Dernier scan bibliothèque</dt>
          <dd className="font-medium text-zinc-100">
            {metrics.lastScanDurationMs !== null
              ? `${metrics.lastScanDurationMs} ms`
              : "—"}
          </dd>
        </div>
        <div className="flex items-center justify-between">
          <dt className="text-zinc-400">Dossiers indexés (actif)</dt>
          <dd className="font-medium text-zinc-100">{metrics.folderCount}</dd>
        </div>
        <div className="flex items-center justify-between">
          <dt className="text-zinc-400">Pages du dossier courant</dt>
          <dd className="font-medium text-zinc-100">
            {metrics.currentImageCount}
          </dd>
        </div>
        <div className="flex items-center justify-between">
          <dt className="text-zinc-400">Cache miniatures disque</dt>
          <dd className="font-medium text-zinc-100">
            {cacheStats
              ? `${cacheStats.fileCount} fich. · ${formatMiB(cacheStats.totalBytes)}`
              : "—"}
          </dd>
        </div>
      </dl>

      <p className="mt-2.5 border-t border-zinc-800/80 pt-2 text-[10px] text-zinc-500">
        100 % local · Ctrl+Shift+D pour masquer
      </p>
    </aside>
  );
}
