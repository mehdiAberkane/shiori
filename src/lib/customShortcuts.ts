export const CUSTOM_SHORTCUTS_STORAGE_KEY = "shiori.customShortcuts.v1";

export type CustomizableShortcutAction =
  | "next"
  | "prev"
  | "zoom-in"
  | "zoom-out"
  | "toggle-fullscreen"
  | "cycle-reading-mode"
  | "toggle-bookmark"
  | "quick-copy";

export type ShortcutMap = Record<CustomizableShortcutAction, string>;

export interface ShortcutDefinition {
  action: CustomizableShortcutAction;
  label: string;
  defaultKey: string;
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  { action: "next", label: "Page suivante", defaultKey: "ArrowRight" },
  { action: "prev", label: "Page précédente", defaultKey: "ArrowLeft" },
  { action: "zoom-in", label: "Zoomer", defaultKey: "+" },
  { action: "zoom-out", label: "Dézoomer", defaultKey: "-" },
  { action: "toggle-fullscreen", label: "Plein écran", defaultKey: "f" },
  {
    action: "cycle-reading-mode",
    label: "Changer de mode de lecture",
    defaultKey: "v",
  },
  { action: "toggle-bookmark", label: "Marque-page", defaultKey: "b" },
  { action: "quick-copy", label: "Copie rapide de la page", defaultKey: "w" },
];

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  next: "ArrowRight",
  prev: "ArrowLeft",
  "zoom-in": "+",
  "zoom-out": "-",
  "toggle-fullscreen": "f",
  "cycle-reading-mode": "v",
  "toggle-bookmark": "b",
  "quick-copy": "w",
};

const FORBIDDEN_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "Escape",
  "Dead",
  "Unidentified",
  "",
]);

export function normalizeShortcutKey(rawKey: string): string {
  if (rawKey.length === 1) {
    return rawKey.toLowerCase();
  }
  return rawKey;
}

export function formatShortcutKey(key: string): string {
  switch (key) {
    case "ArrowRight":
      return "→";
    case "ArrowLeft":
      return "←";
    case "ArrowUp":
      return "↑";
    case "ArrowDown":
      return "↓";
    case " ":
      return "Espace";
    case "PageUp":
      return "Pg. préc.";
    case "PageDown":
      return "Pg. suiv.";
    default:
      return key.length === 1 ? key.toUpperCase() : key;
  }
}

export type AssignShortcutResult =
  | { ok: true; shortcuts: ShortcutMap }
  | {
      ok: false;
      conflictWith?: CustomizableShortcutAction;
      reason: string;
    };

export function findShortcutConflict(
  shortcuts: Readonly<ShortcutMap>,
  action: CustomizableShortcutAction,
  normalizedKey: string,
): CustomizableShortcutAction | null {
  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.action === action) continue;
    if (normalizeShortcutKey(shortcuts[def.action]) === normalizedKey) {
      return def.action;
    }
  }
  return null;
}

const RESERVED_FIXED_VIEWER_KEYS: Readonly<Record<string, string>> = {
  n: "Mode nuit",
  c: "Rognage automatique des marges",
  i: "Détails de l'image",
  m: "Mode de rognage",
  d: "Sens de lecture (RTL / LTR)",
  a: "Défilement automatique Webtoon",
  q: "Fermer la visionneuse",
  l: "Loupe",
  " ": "Page suivante / Défilement",
  "0": "Réinitialiser le zoom",
  "1": "Ajuster à l'écran",
  "2": "Ajuster à la largeur",
  "3": "Ajuster à la hauteur",
  "4": "Taille réelle 1:1",
  Home: "Première page",
  End: "Dernière page",
};

export function assignShortcut(
  shortcuts: Readonly<ShortcutMap>,
  action: CustomizableShortcutAction,
  rawKey: string,
): AssignShortcutResult {
  if (FORBIDDEN_KEYS.has(rawKey)) {
    return {
      ok: false,
      reason: "Cette touche ne peut pas être attribuée à un raccourci.",
    };
  }
  const normalized = normalizeShortcutKey(rawKey);
  const fixedLabel = RESERVED_FIXED_VIEWER_KEYS[normalized];
  if (fixedLabel) {
    return {
      ok: false,
      reason: `La touche « ${formatShortcutKey(normalized)} » est réservée au raccourci fixe « ${fixedLabel} ».`,
    };
  }
  const conflict = findShortcutConflict(shortcuts, action, normalized);
  if (conflict) {
    const conflictLabel =
      SHORTCUT_DEFINITIONS.find((d) => d.action === conflict)?.label ?? conflict;
    return {
      ok: false,
      conflictWith: conflict,
      reason: `La touche « ${formatShortcutKey(normalized)} » est déjà utilisée par « ${conflictLabel} ».`,
    };
  }
  return {
    ok: true,
    shortcuts: {
      ...shortcuts,
      [action]: normalized,
    },
  };
}

export function resetCustomShortcuts(): ShortcutMap {
  return { ...DEFAULT_SHORTCUTS };
}

export function loadCustomShortcuts(): ShortcutMap {
  try {
    const raw = window.localStorage.getItem(CUSTOM_SHORTCUTS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SHORTCUTS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_SHORTCUTS };
    }
    const candidate = parsed as Record<string, unknown>;
    const merged: ShortcutMap = { ...DEFAULT_SHORTCUTS };
    const used = new Set<string>();

    for (const def of SHORTCUT_DEFINITIONS) {
      const val = candidate[def.action];
      if (typeof val === "string" && !FORBIDDEN_KEYS.has(val)) {
        const norm = normalizeShortcutKey(val);
        if (!used.has(norm)) {
          merged[def.action] = norm;
          used.add(norm);
          continue;
        }
      }
      const defNorm = normalizeShortcutKey(def.defaultKey);
      if (!used.has(defNorm)) {
        merged[def.action] = defNorm;
        used.add(defNorm);
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

export function saveCustomShortcuts(shortcuts: Readonly<ShortcutMap>): void {
  try {
    window.localStorage.setItem(
      CUSTOM_SHORTCUTS_STORAGE_KEY,
      JSON.stringify(shortcuts),
    );
  } catch {
    // Ignore storage errors
  }
}
