import { useEffect, useState } from "react";
import {
  BookOpen,
  Download,
  HardDrive,
  Keyboard,
  Palette,
  RotateCcw,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { Modal } from "./Modal";
import {
  type CustomizableShortcutAction,
  DEFAULT_SHORTCUTS,
  SHORTCUT_DEFINITIONS,
  type ShortcutMap,
  assignShortcut,
  formatShortcutKey,
  resetCustomShortcuts,
} from "../lib/customShortcuts";
import type {
  AccentColor,
  AppInfo,
  AppSettings,
  DefaultFitMode,
  DefaultReadingDirection,
  DefaultReadingMode,
  GridDensity,
  ThemeMode,
  ThumbnailCacheStats,
} from "../types/catalog";

interface SettingsModalProps {
  open: boolean;
  info: AppInfo | null;
  settings: AppSettings;
  cacheStats: ThumbnailCacheStats | null;
  clearingCache: boolean;
  checkingUpdate: boolean;
  quickCopyDestination?: string | null;
  onClose: () => void;
  onUpdateSettings: (next: AppSettings) => void;
  onResetSettings: () => void;
  onClearCache: () => void;
  onCheckUpdate: () => void;
  onPickQuickCopyDestination?: () => void;
  onClearQuickCopyDestination?: () => void;
  onExportReadingData?: () => void;
  onImportReadingData?: () => void;
  backupFeedback?: string | null;
  errorMessage?: string | null;
  onDismissError?: () => void;
  customShortcuts?: ShortcutMap;
  onUpdateCustomShortcuts?: (next: ShortcutMap) => void;
}

type SettingsTab =
  | "appearance"
  | "reading"
  | "shortcuts"
  | "performance"
  | "application";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} Go`;
}

const ACCENT_OPTIONS: ReadonlyArray<{
  value: AccentColor;
  label: string;
  swatchClass: string;
}> = [
  { value: "rose", label: "Rose", swatchClass: "bg-[#f43f5e]" },
  { value: "indigo", label: "Indigo", swatchClass: "bg-[#6366f1]" },
  { value: "emerald", label: "Émeraude", swatchClass: "bg-[#10b981]" },
  { value: "amber", label: "Ambre", swatchClass: "bg-[#f59e0b]" },
  { value: "zinc", label: "Neutre", swatchClass: "bg-[#71717a]" },
];

const THEME_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: "dark", label: "Sombre" },
  { value: "light", label: "Clair" },
  { value: "system", label: "Système" },
];

const DENSITY_OPTIONS: ReadonlyArray<{ value: GridDensity; label: string }> = [
  { value: "compact", label: "Compacte" },
  { value: "normal", label: "Normale" },
  { value: "comfortable", label: "Confortable" },
];

const READING_MODE_OPTIONS: ReadonlyArray<{
  value: DefaultReadingMode;
  label: string;
}> = [
  { value: "single", label: "Page simple" },
  { value: "double", label: "Double page" },
  { value: "webtoon", label: "Webtoon" },
];

const DIRECTION_OPTIONS: ReadonlyArray<{
  value: DefaultReadingDirection;
  label: string;
}> = [
  { value: "rtl", label: "Manga (droite → gauche)" },
  { value: "ltr", label: "BD / Comics (gauche → droite)" },
];

const FIT_OPTIONS: ReadonlyArray<{ value: DefaultFitMode; label: string }> = [
  { value: "contain", label: "Ajuster à l'écran" },
  { value: "width", label: "Largeur" },
  { value: "height", label: "Hauteur" },
  { value: "actual", label: "Taille réelle 1:1" },
];

const CACHE_BUDGET_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 256, label: "256 Mo" },
  { value: 512, label: "512 Mo" },
  { value: 1024, label: "1 Go" },
  { value: 2048, label: "2 Go" },
];

const PREFETCH_BUDGET_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 80, label: "80 Mo" },
  { value: 160, label: "160 Mo" },
  { value: 320, label: "320 Mo" },
];

export function SettingsModal({
  open,
  info,
  settings,
  cacheStats,
  clearingCache,
  checkingUpdate,
  quickCopyDestination = null,
  onClose,
  onUpdateSettings,
  onResetSettings,
  onClearCache,
  onCheckUpdate,
  onPickQuickCopyDestination,
  onClearQuickCopyDestination,
  onExportReadingData,
  onImportReadingData,
  backupFeedback,
  errorMessage,
  onDismissError,
  customShortcuts = DEFAULT_SHORTCUTS,
  onUpdateCustomShortcuts,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [capturingAction, setCapturingAction] =
    useState<CustomizableShortcutAction | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !capturingAction) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturingAction(null);
        setShortcutError(null);
        return;
      }
      const result = assignShortcut(customShortcuts, capturingAction, event.key);
      if (result.ok) {
        onUpdateCustomShortcuts?.(result.shortcuts);
        setCapturingAction(null);
        setShortcutError(null);
      } else {
        setShortcutError(result.reason);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, capturingAction, customShortcuts, onUpdateCustomShortcuts]);

  if (!open) return null;

  const patch = (partial: Partial<AppSettings>) => {
    onUpdateSettings({ ...settings, ...partial });
  };

  return (
    <Modal
      ariaLabel="Paramètres globaux"
      onClose={onClose}
      closeOnBackdrop={false}
      closeOnEscape={capturingAction === null}
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Settings className="h-5 w-5 text-rose-400" aria-hidden="true" />
            <h2 className="text-base font-semibold text-white">
              Paramètres globaux
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer les paramètres"
            className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {errorMessage && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-950/60 px-5 py-2.5 text-xs text-rose-200"
          >
            <span className="min-w-0 break-words">{errorMessage}</span>
            {onDismissError && (
              <button
                type="button"
                aria-label="Fermer l'erreur"
                onClick={onDismissError}
                className="shrink-0 rounded p-0.5 text-rose-300 hover:bg-rose-500/20 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav
            aria-label="Catégories de paramètres"
            className="flex shrink-0 gap-1 border-b border-zinc-800 p-2 sm:w-48 sm:flex-col sm:border-r sm:border-b-0 sm:p-3"
          >
            {(
              [
                { id: "appearance", label: "Apparence", icon: Palette },
                { id: "reading", label: "Lecture", icon: BookOpen },
                { id: "shortcuts", label: "Raccourcis", icon: Keyboard },
                { id: "performance", label: "Cache & Perf.", icon: HardDrive },
                { id: "application", label: "Application", icon: Download },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                  activeTab === id
                    ? "bg-rose-500/15 text-rose-300"
                    : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {label}
              </button>
            ))}
          </nav>

          <div className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
            {activeTab === "appearance" && (
              <>
                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Thème
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {THEME_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={settings.theme === opt.value}
                        onClick={() => patch({ theme: opt.value })}
                        className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.theme === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Couleur d&apos;accent
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {ACCENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={settings.accent === opt.value}
                        onClick={() => patch({ accent: opt.value })}
                        className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.accent === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        <span
                          className={`h-3 w-3 rounded-full ${opt.swatchClass}`}
                          aria-hidden="true"
                        />
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Densité de la grille
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {DENSITY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={settings.gridDensity === opt.value}
                        onClick={() => patch({ gridDensity: opt.value })}
                        className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.gridDensity === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>
              </>
            )}

            {activeTab === "reading" && (
              <>
                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Mode de lecture par défaut
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {READING_MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={settings.defaultReadingMode === opt.value}
                        onClick={() => patch({ defaultReadingMode: opt.value })}
                        className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.defaultReadingMode === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Sens de lecture par défaut
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {DIRECTION_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={
                          settings.defaultReadingDirection === opt.value
                        }
                        onClick={() =>
                          patch({ defaultReadingDirection: opt.value })
                        }
                        className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.defaultReadingDirection === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Ajustement d&apos;image par défaut
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {FIT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={settings.defaultFitMode === opt.value}
                        onClick={() => patch({ defaultFitMode: opt.value })}
                        className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.defaultFitMode === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="space-y-3 border-t border-zinc-800 pt-4">
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-xs text-zinc-200">
                      Isoler la couverture en mode double page
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.isolateCover}
                      onChange={(e) =>
                        patch({ isolateCover: e.target.checked })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-xs text-zinc-200">
                      Ouvrir la visionneuse directement en plein écran
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.openViewerFullscreen}
                      onChange={(e) =>
                        patch({ openViewerFullscreen: e.target.checked })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-xs text-zinc-200">
                      Tourner les pages au clic par zones (bords gauche/droite, centre = barres)
                    </span>
                    <input
                      type="checkbox"
                      aria-label="Activer le clic par zones"
                      checked={settings.clickZonesEnabled ?? true}
                      onChange={(e) =>
                        patch({ clickZonesEnabled: e.target.checked })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                  </label>
                  {(settings.clickZonesEnabled ?? true) && (
                    <label className="block space-y-1.5 pt-1">
                      <div className="flex items-center justify-between text-xs text-zinc-300">
                        <span>Largeur des zones latérales</span>
                        <span className="font-mono text-zinc-100">
                          {settings.clickZoneWidthPercent ?? 30}%
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="Largeur des zones latérales"
                        min={10}
                        max={45}
                        step={5}
                        value={settings.clickZoneWidthPercent ?? 30}
                        onChange={(e) =>
                          patch({
                            clickZoneWidthPercent: Number(e.target.value),
                          })
                        }
                        className="h-1.5 w-full cursor-pointer accent-rose-500"
                      />
                    </label>
                  )}
                </section>
              </>
            )}

            {activeTab === "performance" && (
              <>
                <section className="space-y-2">
                  <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    Taille maximale du cache de miniatures
                  </p>
                  <div className="grid grid-cols-4 gap-2">
                    {CACHE_BUDGET_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={settings.maxThumbCacheMb === opt.value}
                        onClick={() => patch({ maxThumbCacheMb: opt.value })}
                        className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                          settings.maxThumbCacheMb === opt.value
                            ? "border-rose-500 bg-rose-500/15 text-white"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                  <div>
                    <p className="text-xs font-medium text-zinc-100">
                      Cache des miniatures sur disque
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {cacheStats
                        ? `${formatBytes(cacheStats.totalBytes)} · ${cacheStats.fileCount} fichiers`
                        : "Calcul en cours…"}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={clearingCache}
                    onClick={onClearCache}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-rose-500/60 hover:text-white disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                    {clearingCache
                      ? "Vidage…"
                      : "Vider le cache des miniatures"}
                  </button>
                </section>

                <section className="space-y-3 border-t border-zinc-800 pt-4">
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-xs text-zinc-200">
                      Préchargement des pages voisines dans la visionneuse
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.prefetchEnabled}
                      onChange={(e) =>
                        patch({ prefetchEnabled: e.target.checked })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                  </label>

                  <div className="space-y-2">
                    <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                      Budget mémoire du préchargement
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {PREFETCH_BUDGET_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={!settings.prefetchEnabled}
                          aria-pressed={settings.prefetchBudgetMb === opt.value}
                          onClick={() => patch({ prefetchBudgetMb: opt.value })}
                          className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 ${
                            settings.prefetchBudgetMb === opt.value
                              ? "border-rose-500 bg-rose-500/15 text-white"
                              : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </>
            )}

            {activeTab === "shortcuts" && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-zinc-100">
                      Raccourcis de la visionneuse
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Clique sur un raccourci puis appuie sur la nouvelle touche
                      (Échap pour annuler).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCapturingAction(null);
                      setShortcutError(null);
                      onUpdateCustomShortcuts?.(resetCustomShortcuts());
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Par défaut
                  </button>
                </div>

                {shortcutError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
                  >
                    {shortcutError}
                  </p>
                )}

                <ul className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-950/60">
                  {SHORTCUT_DEFINITIONS.map((def) => {
                    const isCapturing = capturingAction === def.action;
                    return (
                      <li
                        key={def.action}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <span className="text-zinc-200">{def.label}</span>
                        <button
                          type="button"
                          aria-label={`Modifier le raccourci ${def.label}`}
                          onClick={() => {
                            setShortcutError(null);
                            setCapturingAction(isCapturing ? null : def.action);
                          }}
                          className={`min-w-[84px] rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                            isCapturing
                              ? "border-rose-500 bg-rose-500/20 text-rose-200"
                              : "border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:text-white"
                          }`}
                        >
                          {isCapturing
                            ? "Appuyer…"
                            : formatShortcutKey(customShortcuts[def.action])}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {activeTab === "application" && (
              <>
                {onPickQuickCopyDestination && (
                  <section className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                    <p className="text-xs font-medium text-zinc-100">
                      Dossier de copie rapide
                    </p>
                    <p className="truncate text-xs text-zinc-400">
                      {quickCopyDestination ?? "Aucun dossier défini"}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={onPickQuickCopyDestination}
                        className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-rose-500"
                      >
                        Choisir le dossier de copie rapide
                      </button>
                      {quickCopyDestination && onClearQuickCopyDestination && (
                        <button
                          type="button"
                          onClick={onClearQuickCopyDestination}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:text-white"
                        >
                          Effacer
                        </button>
                      )}
                    </div>
                  </section>
                )}

                <section className="space-y-3">
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-xs text-zinc-200">
                      Vérifier automatiquement les mises à jour au démarrage
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.autoCheckUpdates}
                      onChange={(e) =>
                        patch({ autoCheckUpdates: e.target.checked })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-xs text-zinc-200">
                      Surveiller automatiquement les bibliothèques (temps réel)
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.watchLibraries ?? true}
                      onChange={(e) =>
                        patch({ watchLibraries: e.target.checked })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                  </label>
                </section>

                <section className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                  <div>
                    <p className="text-xs font-medium text-zinc-100">
                      Shiori {info ? `v${info.version}` : ""}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Mises à jour vérifiées via GitHub Releases (SHA-256)
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={checkingUpdate}
                    onClick={onCheckUpdate}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {checkingUpdate
                      ? "Recherche…"
                      : "Rechercher une mise à jour"}
                  </button>
                </section>

                {(onExportReadingData || onImportReadingData) && (
                  <section className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                    <div>
                      <p className="text-xs font-medium text-zinc-100">
                        Sauvegarde et restauration des données de lecture
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Exporte ou restaure votre progression, favoris, tags, notes et marque-pages (5 sauvegardes automatiques tournantes conservées).
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {onExportReadingData && (
                        <button
                          type="button"
                          onClick={onExportReadingData}
                          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
                        >
                          Exporter une sauvegarde
                        </button>
                      )}
                      {onImportReadingData && (
                        <button
                          type="button"
                          onClick={onImportReadingData}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-indigo-500/60 hover:text-white"
                        >
                          Importer une sauvegarde
                        </button>
                      )}
                    </div>
                    {backupFeedback && (
                      <p className="text-xs text-emerald-300">{backupFeedback}</p>
                    )}
                  </section>
                )}

                <section className="border-t border-zinc-800 pt-4">
                  {confirmingReset ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-amber-200">
                        Réinitialiser tous les paramètres ?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmingReset(false);
                          onResetSettings();
                        }}
                        className="rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-rose-500"
                      >
                        Confirmer la réinitialisation
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingReset(false)}
                        className="rounded-xl border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800"
                      >
                        Annuler
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingReset(true)}
                      className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-300 transition-colors hover:border-rose-500/60 hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                      Réinitialiser les paramètres par défaut
                    </button>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
