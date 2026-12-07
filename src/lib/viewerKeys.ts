export type FitMode = "contain" | "width" | "height" | "actual";

export type ViewerKeyAction =
  | "next"
  | "prev"
  | "first"
  | "last"
  | "toggle-fullscreen"
  | "toggle-bookmark"
  | "toggle-comfort-panel"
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

export function resolveViewerKeyAction(event: KeyLikeEvent): ViewerKeyAction {
  const tag = event.targetTagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return event.key === "Escape" ? "escape" : null;
  }

  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }

  switch (event.key) {
    case "ArrowRight":
    case "PageDown":
    case " ":
    case "d":
    case "D":
      return "next";
    case "ArrowLeft":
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
    case "f":
    case "F":
      return "toggle-fullscreen";
    case "b":
    case "B":
      return "toggle-bookmark";
    case "c":
    case "C":
      return "toggle-comfort-panel";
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
