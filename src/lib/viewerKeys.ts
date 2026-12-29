import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_DEFINITIONS,
  type ShortcutMap,
  normalizeShortcutKey,
} from "./customShortcuts";

export type FitMode = "contain" | "width" | "height" | "actual";

export type ViewerKeyAction =
  | "next"
  | "prev"
  | "first"
  | "last"
  | "zoom-in"
  | "zoom-out"
  | "toggle-fullscreen"
  | "cycle-reading-mode"
  | "toggle-bookmark"
  | "quick-copy"
  | "toggle-comfort-panel"
  | "toggle-image-info"
  | "toggle-margin-crop"
  | "toggle-night-mode"
  | "fit-contain"
  | "fit-width"
  | "fit-height"
  | "fit-actual"
  | "escape"
  | null;

export interface KeyLikeEvent {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  targetTagName?: string;
}

export function resolveViewerKeyAction(
  event: KeyLikeEvent,
  customShortcuts: Readonly<ShortcutMap> = DEFAULT_SHORTCUTS,
): ViewerKeyAction {
  const tag = event.targetTagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return event.key === "Escape" ? "escape" : null;
  }

  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }

  const normalizedKey = normalizeShortcutKey(event.key);

  // Check user-configured shortcuts first so rebindings always take precedence
  for (const def of SHORTCUT_DEFINITIONS) {
    if (normalizeShortcutKey(customShortcuts[def.action]) === normalizedKey) {
      return def.action;
    }
  }

  // Secondary / built-in shortcuts that were not rebound to another custom action
  switch (event.key) {
    case "PageDown":
    case " ":
    case "d":
    case "D":
      return "next";
    case "PageUp":
    case "a":
    case "A":
    case "q":
    case "Q":
      return "prev";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "F11":
      return "toggle-fullscreen";
    case "c":
    case "C":
      return "toggle-comfort-panel";
    case "i":
    case "I":
      return "toggle-image-info";
    case "m":
    case "M":
      return "toggle-margin-crop";
    case "n":
    case "N":
      return "toggle-night-mode";
    case "1":
      return "fit-contain";
    case "2":
      return "fit-width";
    case "3":
      return "fit-height";
    case "4":
      return "fit-actual";
    case "Escape":
      return "escape";
    default:
      return null;
  }
}
