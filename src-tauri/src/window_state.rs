use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const WINDOW_STATE_FILE_NAME: &str = "window-state.json";
pub const WINDOW_STATE_SCHEMA_VERSION: u32 = 1;

const MIN_WINDOW_WIDTH: u32 = 320;
const MIN_WINDOW_HEIGHT: u32 = 240;
const MIN_VISIBLE_OVERLAP_X: i32 = 100;
const MIN_VISIBLE_OVERLAP_Y: i32 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedWindowState {
    schema_version: u32,
    geometry: WindowGeometry,
}

#[derive(Debug, Default)]
struct WindowStateInner {
    saved: Option<WindowGeometry>,
    last_normal: Option<WindowGeometry>,
    pre_fullscreen: Option<WindowGeometry>,
    dirty: bool,
}

pub struct WindowStateStore {
    file_path: PathBuf,
    inner: Mutex<WindowStateInner>,
}

impl WindowStateStore {
    /// Loads `window-state.json` from `data_dir` if present and valid.
    /// Corrupted files are backed up with a `.corrupt.<ts>.bak` suffix.
    ///
    /// # Errors
    ///
    /// Returns an error if `data_dir` cannot be created.
    pub fn new(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create window state directory: {e}"))?;
        let file_path = data_dir.join(WINDOW_STATE_FILE_NAME);
        let loaded = load_persisted_geometry(&file_path);
        let last_normal = loaded.filter(|g| !g.maximized);
        Ok(Self {
            file_path,
            inner: Mutex::new(WindowStateInner {
                saved: loaded,
                last_normal,
                pre_fullscreen: None,
                dirty: false,
            }),
        })
    }

    #[must_use]
    pub fn saved_geometry(&self) -> Option<WindowGeometry> {
        self.inner.lock().expect("window state lock poisoned").saved
    }

    /// Updates the latest known non-fullscreen window geometry in memory.
    /// When the window transitions to maximized, preserves the last non-maximized
    /// bounds if available so unmaximizing restores the normal size/position.
    pub fn record_geometry(&self, geom: WindowGeometry) {
        if geom.width < MIN_WINDOW_WIDTH || geom.height < MIN_WINDOW_HEIGHT {
            return;
        }
        let mut guard = self.inner.lock().expect("window state lock poisoned");
        let next = if geom.maximized {
            if let Some(prev) = guard.last_normal {
                WindowGeometry {
                    maximized: true,
                    ..prev
                }
            } else {
                geom
            }
        } else {
            guard.last_normal = Some(geom);
            geom
        };
        if guard.saved != Some(next) {
            guard.saved = Some(next);
            guard.dirty = true;
        }
    }

    /// Captures the pre-fullscreen geometry so exiting fullscreen can restore
    /// the exact position, size, and maximized/snapped state.
    pub fn capture_pre_fullscreen(&self, current: WindowGeometry) {
        let mut guard = self.inner.lock().expect("window state lock poisoned");
        if guard.pre_fullscreen.is_some() {
            return;
        }
        let snapshot = if current.maximized {
            if let Some(prev) = guard.last_normal {
                WindowGeometry {
                    maximized: true,
                    ..prev
                }
            } else {
                current
            }
        } else {
            current
        };
        guard.pre_fullscreen = Some(snapshot);
    }

    /// Consumes and returns the captured pre-fullscreen geometry, if any.
    #[must_use]
    pub fn take_pre_fullscreen(&self) -> Option<WindowGeometry> {
        self.inner
            .lock()
            .expect("window state lock poisoned")
            .pre_fullscreen
            .take()
    }

    /// Persists the current geometry atomically to disk when modified.
    ///
    /// # Errors
    ///
    /// Returns an error if atomic serialization/write fails.
    pub fn flush(&self) -> Result<(), String> {
        let geom = {
            let mut guard = self.inner.lock().expect("window state lock poisoned");
            if !guard.dirty {
                return Ok(());
            }
            guard.dirty = false;
            guard.saved
        };
        if let Some(geometry) = geom {
            persist_geometry_atomic(&self.file_path, geometry)?;
        }
        Ok(())
    }
}

/// Validates a saved window geometry against the currently connected monitors.
/// Returns `None` when dimensions are invalid. When the saved window would be
/// off-screen (e.g. a secondary monitor was disconnected), relocates and clamps
/// it safely onto the first available monitor.
#[must_use]
pub fn validate_geometry_for_monitors(
    geom: WindowGeometry,
    monitors: &[MonitorRect],
) -> Option<WindowGeometry> {
    if geom.width < MIN_WINDOW_WIDTH || geom.height < MIN_WINDOW_HEIGHT {
        return None;
    }
    if monitors.is_empty() {
        return Some(geom);
    }

    let win_w = i32::try_from(geom.width).unwrap_or(i32::MAX);
    let win_h = i32::try_from(geom.height).unwrap_or(i32::MAX);
    let win_right = geom.x.saturating_add(win_w);
    let win_bottom = geom.y.saturating_add(win_h);

    let is_visible_on_any = monitors.iter().any(|m| {
        let mon_w = i32::try_from(m.width).unwrap_or(i32::MAX);
        let mon_h = i32::try_from(m.height).unwrap_or(i32::MAX);
        let mon_right = m.x.saturating_add(mon_w);
        let mon_bottom = m.y.saturating_add(mon_h);

        let overlap_x = win_right.min(mon_right).saturating_sub(geom.x.max(m.x));
        let overlap_y = win_bottom.min(mon_bottom).saturating_sub(geom.y.max(m.y));
        overlap_x >= MIN_VISIBLE_OVERLAP_X && overlap_y >= MIN_VISIBLE_OVERLAP_Y
    });

    if is_visible_on_any {
        return Some(geom);
    }

    // Fallback onto the primary/first monitor, clamping size and centering safely.
    let primary = monitors[0];
    let clamped_w = geom.width.min(primary.width).max(MIN_WINDOW_WIDTH);
    let clamped_h = geom.height.min(primary.height).max(MIN_WINDOW_HEIGHT);
    let offset_x = i32::try_from(primary.width.saturating_sub(clamped_w) / 2).unwrap_or(0);
    let offset_y = i32::try_from(primary.height.saturating_sub(clamped_h) / 2).unwrap_or(0);

    Some(WindowGeometry {
        x: primary.x.saturating_add(offset_x),
        y: primary.y.saturating_add(offset_y),
        width: clamped_w,
        height: clamped_h,
        maximized: geom.maximized,
    })
}

fn load_persisted_geometry(file_path: &Path) -> Option<WindowGeometry> {
    let raw = fs::read_to_string(file_path).ok()?;
    match serde_json::from_str::<PersistedWindowState>(&raw) {
        Ok(parsed)
            if parsed.schema_version == WINDOW_STATE_SCHEMA_VERSION
                && parsed.geometry.width >= MIN_WINDOW_WIDTH
                && parsed.geometry.height >= MIN_WINDOW_HEIGHT =>
        {
            Some(parsed.geometry)
        }
        _ => {
            backup_corrupted_file(file_path);
            None
        }
    }
}

fn backup_corrupted_file(file_path: &Path) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let backup_name = format!("{WINDOW_STATE_FILE_NAME}.corrupt.{ts}.bak");
    if let Some(parent) = file_path.parent() {
        let _ = fs::rename(file_path, parent.join(backup_name));
    }
}

fn persist_geometry_atomic(file_path: &Path, geometry: WindowGeometry) -> Result<(), String> {
    let payload = PersistedWindowState {
        schema_version: WINDOW_STATE_SCHEMA_VERSION,
        geometry,
    };
    let encoded = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("failed to serialize window state: {e}"))?;
    let parent = file_path
        .parent()
        .ok_or_else(|| "invalid window state path".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("failed to create window state dir: {e}"))?;

    static WINDOW_TMP_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let seq = WINDOW_TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_path = parent.join(format!(
        "{WINDOW_STATE_FILE_NAME}.tmp.{}.{seq}",
        std::process::id()
    ));
    fs::write(&tmp_path, encoded)
        .map_err(|e| format!("failed to write temporary window state: {e}"))?;
    if let Err(err) = fs::rename(&tmp_path, file_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to commit window state file: {err}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn persists_and_reloads_window_geometry_atomically() {
        let dir = tempdir().expect("tempdir");
        let store = WindowStateStore::new(dir.path()).expect("init store");
        assert_eq!(store.saved_geometry(), None);

        let snapped_right = WindowGeometry {
            x: 960,
            y: 0,
            width: 960,
            height: 1040,
            maximized: false,
        };
        store.record_geometry(snapped_right);
        store.flush().expect("flush geometry");

        let reloaded = WindowStateStore::new(dir.path()).expect("reload store");
        assert_eq!(reloaded.saved_geometry(), Some(snapped_right));
    }

    #[test]
    fn recovers_cleanly_from_corrupted_window_state_file() {
        let dir = tempdir().expect("tempdir");
        fs::write(dir.path().join(WINDOW_STATE_FILE_NAME), "corrupted{{{").expect("write corrupt");

        let store = WindowStateStore::new(dir.path()).expect("init store");
        assert_eq!(store.saved_geometry(), None);

        let has_backup = fs::read_dir(dir.path())
            .expect("read dir")
            .filter_map(Result::ok)
            .any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("window-state.json.corrupt.")
            });
        assert!(has_backup, "expected backup of corrupted window state");
    }

    #[test]
    fn captures_and_restores_pre_fullscreen_geometry_for_snapped_and_maximized_windows() {
        let dir = tempdir().expect("tempdir");
        let store = WindowStateStore::new(dir.path()).expect("init store");

        // Snapped right half of a 1920x1080 screen
        let snapped = WindowGeometry {
            x: 960,
            y: 0,
            width: 960,
            height: 1040,
            maximized: false,
        };
        store.record_geometry(snapped);
        store.capture_pre_fullscreen(snapped);
        assert_eq!(store.take_pre_fullscreen(), Some(snapped));
        assert_eq!(store.take_pre_fullscreen(), None);

        // Maximized window preserves normal bounds inside pre-fullscreen snapshot
        let maximized_event = WindowGeometry {
            x: -8,
            y: -8,
            width: 1936,
            height: 1056,
            maximized: true,
        };
        store.record_geometry(maximized_event);
        store.capture_pre_fullscreen(maximized_event);
        let restored = store.take_pre_fullscreen().expect("restored maximized");
        assert!(restored.maximized);
        assert_eq!(restored.x, snapped.x);
        assert_eq!(restored.width, snapped.width);
    }

    #[test]
    fn validates_multi_monitor_bounds_and_recovers_offscreen_window() {
        let primary = MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let secondary = MonitorRect {
            x: 1920,
            y: 0,
            width: 1920,
            height: 1080,
        };

        // Window on secondary monitor is kept as-is when secondary is connected
        let on_secondary = WindowGeometry {
            x: 2020,
            y: 120,
            width: 1280,
            height: 820,
            maximized: false,
        };
        assert_eq!(
            validate_geometry_for_monitors(on_secondary, &[primary, secondary]),
            Some(on_secondary)
        );

        // When secondary monitor is disconnected, window is relocated safely onto primary
        let relocated = validate_geometry_for_monitors(on_secondary, &[primary])
            .expect("relocated onto primary");
        assert_eq!(relocated.width, 1280);
        assert_eq!(relocated.height, 820);
        assert!(relocated.x >= 0 && relocated.x < 1920);
        assert!(relocated.y >= 0 && relocated.y < 1080);

        // Oversized window is clamped to monitor dimensions
        let huge = WindowGeometry {
            x: 5000,
            y: 5000,
            width: 3840,
            height: 2160,
            maximized: false,
        };
        let clamped = validate_geometry_for_monitors(huge, &[primary]).expect("clamped");
        assert_eq!(clamped.width, 1920);
        assert_eq!(clamped.height, 1080);
        assert_eq!(clamped.x, 0);
        assert_eq!(clamped.y, 0);

        // Invalid tiny dimensions are rejected
        assert_eq!(
            validate_geometry_for_monitors(
                WindowGeometry {
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 100,
                    maximized: false,
                },
                &[primary]
            ),
            None
        );
    }
}
