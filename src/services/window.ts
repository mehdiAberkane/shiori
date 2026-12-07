import { invoke, isTauri } from "@tauri-apps/api/core";

export async function setWindowFullscreen(enabled: boolean): Promise<boolean> {
  if (isTauri()) {
    return invoke<boolean>("set_window_fullscreen", { enabled });
  }

  if (typeof document !== "undefined") {
    try {
      if (enabled && !document.fullscreenElement) {
        if (typeof document.documentElement.requestFullscreen === "function") {
          await document.documentElement.requestFullscreen();
        }
      } else if (!enabled && document.fullscreenElement) {
        if (typeof document.exitFullscreen === "function") {
          await document.exitFullscreen();
        }
      }
    } catch {
      // Browser environments without user gesture or jsdom still keep logical fullscreen state
    }
  }

  return enabled;
}
