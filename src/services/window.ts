import { invoke, isTauri } from "@tauri-apps/api/core";

let logicalFullscreen = false;

export async function getWindowFullscreen(): Promise<boolean> {
  if (typeof document !== "undefined" && document.fullscreenElement) {
    logicalFullscreen = true;
    return true;
  }
  return logicalFullscreen;
}

export async function setWindowFullscreen(enabled: boolean): Promise<boolean> {
  if (isTauri()) {
    const actual = await invoke<boolean>("set_window_fullscreen", { enabled });
    logicalFullscreen = actual;
    return actual;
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

  logicalFullscreen = enabled;
  return enabled;
}
