use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const SETTINGS_FILE_NAME: &str = "settings.json";
pub const SETTINGS_SCHEMA_VERSION: u32 = 1;

pub const MIN_THUMB_CACHE_MB: u64 = 256;
pub const MAX_THUMB_CACHE_MB: u64 = 2048;
pub const DEFAULT_THUMB_CACHE_MB: u64 = 512;

pub const MIN_PREFETCH_BUDGET_MB: u64 = 80;
pub const MAX_PREFETCH_BUDGET_MB: u64 = 320;
pub const DEFAULT_PREFETCH_BUDGET_MB: u64 = 160;

pub const MIN_CLICK_ZONE_WIDTH_PERCENT: u8 = 10;
pub const MAX_CLICK_ZONE_WIDTH_PERCENT: u8 = 45;
pub const DEFAULT_CLICK_ZONE_WIDTH_PERCENT: u8 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AccentColor {
    #[default]
    Rose,
    Indigo,
    Emerald,
    Amber,
    Zinc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum GridDensity {
    Compact,
    #[default]
    Normal,
    Comfortable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum FolderViewMode {
    GridLg,
    #[default]
    GridMd,
    GridSm,
    CompactFolders,
    List,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DefaultReadingMode {
    #[default]
    Single,
    Double,
    Webtoon,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DefaultReadingDirection {
    #[default]
    Rtl,
    Ltr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DefaultFitMode {
    #[default]
    Contain,
    Width,
    Height,
    Actual,
}

fn default_true() -> bool {
    true
}

fn default_thumb_cache_mb() -> u64 {
    DEFAULT_THUMB_CACHE_MB
}

fn default_prefetch_budget_mb() -> u64 {
    DEFAULT_PREFETCH_BUDGET_MB
}

fn default_click_zone_width_percent() -> u8 {
    DEFAULT_CLICK_ZONE_WIDTH_PERCENT
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct AppSettings {
    #[serde(default)]
    pub theme: ThemeMode,
    #[serde(default)]
    pub accent: AccentColor,
    #[serde(default)]
    pub grid_density: GridDensity,
    #[serde(default)]
    pub folder_view_mode: FolderViewMode,
    #[serde(default)]
    pub default_reading_mode: DefaultReadingMode,
    #[serde(default)]
    pub default_reading_direction: DefaultReadingDirection,
    #[serde(default)]
    pub default_fit_mode: DefaultFitMode,
    #[serde(default = "default_true")]
    pub isolate_cover: bool,
    #[serde(default)]
    pub open_viewer_fullscreen: bool,
    #[serde(default = "default_true")]
    pub click_zones_enabled: bool,
    #[serde(default = "default_click_zone_width_percent")]
    pub click_zone_width_percent: u8,
    #[serde(default = "default_thumb_cache_mb")]
    pub max_thumb_cache_mb: u64,
    #[serde(default = "default_true")]
    pub prefetch_enabled: bool,
    #[serde(default = "default_prefetch_budget_mb")]
    pub prefetch_budget_mb: u64,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub watch_libraries: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: ThemeMode::Dark,
            accent: AccentColor::Rose,
            grid_density: GridDensity::Normal,
            folder_view_mode: FolderViewMode::GridMd,
            default_reading_mode: DefaultReadingMode::Single,
            default_reading_direction: DefaultReadingDirection::Rtl,
            default_fit_mode: DefaultFitMode::Contain,
            isolate_cover: true,
            open_viewer_fullscreen: false,
            click_zones_enabled: true,
            click_zone_width_percent: DEFAULT_CLICK_ZONE_WIDTH_PERCENT,
            max_thumb_cache_mb: DEFAULT_THUMB_CACHE_MB,
            prefetch_enabled: true,
            prefetch_budget_mb: DEFAULT_PREFETCH_BUDGET_MB,
            auto_check_updates: true,
            watch_libraries: true,
        }
    }
}

impl AppSettings {
    /// Validates all numeric bounds strictly before persisting or applying settings.
    ///
    /// # Errors
    ///
    /// Returns a descriptive error string when a setting is outside its allowed range.
    pub fn validate(&self) -> Result<(), String> {
        if !(MIN_THUMB_CACHE_MB..=MAX_THUMB_CACHE_MB).contains(&self.max_thumb_cache_mb) {
            return Err(format!(
                "maxThumbCacheMb must be between {MIN_THUMB_CACHE_MB} and {MAX_THUMB_CACHE_MB}"
            ));
        }
        if !(MIN_PREFETCH_BUDGET_MB..=MAX_PREFETCH_BUDGET_MB).contains(&self.prefetch_budget_mb) {
            return Err(format!(
                "prefetchBudgetMb must be between {MIN_PREFETCH_BUDGET_MB} and {MAX_PREFETCH_BUDGET_MB}"
            ));
        }
        if !(MIN_CLICK_ZONE_WIDTH_PERCENT..=MAX_CLICK_ZONE_WIDTH_PERCENT)
            .contains(&self.click_zone_width_percent)
        {
            return Err(format!(
                "clickZoneWidthPercent must be between {MIN_CLICK_ZONE_WIDTH_PERCENT} and {MAX_CLICK_ZONE_WIDTH_PERCENT}"
            ));
        }
        Ok(())
    }

    /// Resets only individual out-of-bounds fields to their defaults instead of discarding
    /// all valid user settings when loading `settings.json` (SHI-95).
    pub fn sanitize_in_place(&mut self) {
        if !(MIN_THUMB_CACHE_MB..=MAX_THUMB_CACHE_MB).contains(&self.max_thumb_cache_mb) {
            self.max_thumb_cache_mb = DEFAULT_THUMB_CACHE_MB;
        }
        if !(MIN_PREFETCH_BUDGET_MB..=MAX_PREFETCH_BUDGET_MB).contains(&self.prefetch_budget_mb) {
            self.prefetch_budget_mb = DEFAULT_PREFETCH_BUDGET_MB;
        }
        if !(MIN_CLICK_ZONE_WIDTH_PERCENT..=MAX_CLICK_ZONE_WIDTH_PERCENT)
            .contains(&self.click_zone_width_percent)
        {
            self.click_zone_width_percent = DEFAULT_CLICK_ZONE_WIDTH_PERCENT;
        }
    }

    #[must_use]
    pub fn max_thumb_cache_bytes(&self) -> u64 {
        self.max_thumb_cache_mb.saturating_mul(1024 * 1024)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailCacheStats {
    pub total_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedSettingsFile {
    schema_version: u32,
    settings: AppSettings,
    #[serde(default)]
    quick_copy_dir: Option<String>,
}

struct SettingsInner {
    settings: AppSettings,
    quick_copy_dir: Option<PathBuf>,
}

pub struct SettingsStore {
    file_path: PathBuf,
    current: RwLock<SettingsInner>,
}

impl SettingsStore {
    /// Loads `settings.json` from `data_dir`, returning clean defaults when missing or corrupted.
    /// Corrupted files are backed up beside `settings.json` with a `.corrupt.<ts>.bak` suffix.
    ///
    /// # Errors
    ///
    /// Returns an error if `data_dir` cannot be created.
    pub fn new(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create settings directory: {e}"))?;
        let file_path = data_dir.join(SETTINGS_FILE_NAME);
        let (settings, quick_copy_dir) = load_or_default(&file_path);
        Ok(Self {
            file_path,
            current: RwLock::new(SettingsInner {
                settings,
                quick_copy_dir,
            }),
        })
    }

    #[must_use]
    pub fn get(&self) -> AppSettings {
        self.current
            .read()
            .expect("settings lock poisoned")
            .settings
            .clone()
    }

    #[must_use]
    pub fn quick_copy_destination(&self) -> Option<PathBuf> {
        self.current
            .read()
            .expect("settings lock poisoned")
            .quick_copy_dir
            .clone()
    }

    #[must_use]
    pub fn quick_copy_display(&self) -> Option<String> {
        self.quick_copy_destination().map(|p| {
            let raw = p.to_string_lossy();
            raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
        })
    }

    /// Sets or clears the quick-copy destination directory (chosen via native OS dialog)
    /// and persists atomically without exposing arbitrary IPC paths.
    ///
    /// # Errors
    ///
    /// Returns an error if the directory does not exist or disk persistence fails.
    pub fn set_quick_copy_destination(
        &self,
        dir: Option<PathBuf>,
    ) -> Result<Option<String>, String> {
        let canonical = match dir {
            Some(p) => {
                if crate::folder_ops::is_unc_network_path(&p) {
                    return Err("quick-copy destination cannot be a network UNC share".to_string());
                }
                let c = fs::canonicalize(&p)
                    .map_err(|e| format!("invalid quick-copy destination: {e}"))?;
                if crate::folder_ops::is_unc_network_path(&c) {
                    return Err("quick-copy destination cannot be a network UNC share".to_string());
                }
                if !c.is_dir() {
                    return Err("quick-copy destination must be a directory".to_string());
                }
                Some(c)
            }
            None => None,
        };
        let settings_snapshot = {
            let guard = self.current.read().expect("settings lock poisoned");
            guard.settings.clone()
        };
        persist_atomic(&self.file_path, &settings_snapshot, canonical.as_deref())?;
        self.current
            .write()
            .expect("settings lock poisoned")
            .quick_copy_dir = canonical;
        Ok(self.quick_copy_display())
    }

    /// Validates and atomically persists updated application settings.
    ///
    /// # Errors
    ///
    /// Returns an error if validation fails or atomic disk persistence fails.
    pub fn update(&self, settings: AppSettings) -> Result<AppSettings, String> {
        settings.validate()?;
        let quick_copy = self.quick_copy_destination();
        persist_atomic(&self.file_path, &settings, quick_copy.as_deref())?;
        self.current
            .write()
            .expect("settings lock poisoned")
            .settings = settings.clone();
        Ok(settings)
    }

    /// Resets all application settings to their defaults and persists them atomically.
    ///
    /// # Errors
    ///
    /// Returns an error if atomic disk persistence fails.
    pub fn reset(&self) -> Result<AppSettings, String> {
        self.update(AppSettings::default())
    }
}

fn load_or_default(file_path: &Path) -> (AppSettings, Option<PathBuf>) {
    let Ok(raw) = fs::read_to_string(file_path) else {
        return (AppSettings::default(), None);
    };
    match serde_json::from_str::<PersistedSettingsFile>(&raw) {
        Ok(mut parsed) if parsed.schema_version == SETTINGS_SCHEMA_VERSION => {
            parsed.settings.sanitize_in_place();
            let validated_quick_copy = parsed
                .quick_copy_dir
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .filter(|p| !crate::folder_ops::is_unc_network_path(p));
            (parsed.settings, validated_quick_copy)
        }
        _ => {
            backup_corrupted_file(file_path);
            (AppSettings::default(), None)
        }
    }
}

fn backup_corrupted_file(file_path: &Path) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let backup_name = format!("{SETTINGS_FILE_NAME}.corrupt.{ts}.bak");
    if let Some(parent) = file_path.parent() {
        let _ = fs::rename(file_path, parent.join(backup_name));
    }
}

fn persist_atomic(
    file_path: &Path,
    settings: &AppSettings,
    quick_copy_dir: Option<&Path>,
) -> Result<(), String> {
    let payload = PersistedSettingsFile {
        schema_version: SETTINGS_SCHEMA_VERSION,
        settings: settings.clone(),
        quick_copy_dir: quick_copy_dir.map(|p| p.to_string_lossy().into_owned()),
    };
    let encoded = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("failed to serialize settings: {e}"))?;

    let parent = file_path
        .parent()
        .ok_or_else(|| "invalid settings file path".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("failed to create settings parent dir: {e}"))?;

    static SETTINGS_TMP_SEQ: std::sync::atomic::AtomicUsize =
        std::sync::atomic::AtomicUsize::new(0);
    let seq = SETTINGS_TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_path = parent.join(format!(
        "{SETTINGS_FILE_NAME}.tmp.{}.{seq}",
        std::process::id()
    ));
    fs::write(&tmp_path, encoded)
        .map_err(|e| format!("failed to write temporary settings file: {e}"))?;

    if let Err(err) = fs::rename(&tmp_path, file_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to finalize atomic settings file: {err}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn returns_defaults_when_file_missing_and_persists_atomically() {
        let dir = tempdir().expect("tempdir");
        let store = SettingsStore::new(dir.path()).expect("init settings store");
        assert_eq!(store.get(), AppSettings::default());

        let updated = AppSettings {
            theme: ThemeMode::Light,
            accent: AccentColor::Indigo,
            grid_density: GridDensity::Compact,
            folder_view_mode: FolderViewMode::List,
            default_reading_mode: DefaultReadingMode::Webtoon,
            default_reading_direction: DefaultReadingDirection::Ltr,
            default_fit_mode: DefaultFitMode::Width,
            isolate_cover: false,
            open_viewer_fullscreen: true,
            click_zones_enabled: false,
            click_zone_width_percent: 35,
            max_thumb_cache_mb: 1024,
            prefetch_enabled: false,
            prefetch_budget_mb: 320,
            auto_check_updates: false,
            watch_libraries: false,
        };
        let saved = store.update(updated.clone()).expect("update settings");
        assert_eq!(saved, updated);

        // Reload from disk in a fresh store instance.
        let reloaded = SettingsStore::new(dir.path()).expect("reload settings store");
        assert_eq!(reloaded.get(), updated);

        // Reset restores defaults and persists them.
        let reset = reloaded.reset().expect("reset settings");
        assert_eq!(reset, AppSettings::default());
        let after_reset = SettingsStore::new(dir.path()).expect("reload after reset");
        assert_eq!(after_reset.get(), AppSettings::default());
    }

    #[test]
    fn backs_up_corrupted_settings_file_and_recovers_with_defaults() {
        let dir = tempdir().expect("tempdir");
        let settings_path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(&settings_path, "{ not valid json").expect("write corrupt settings");

        let store = SettingsStore::new(dir.path()).expect("recover settings store");
        assert_eq!(store.get(), AppSettings::default());

        let has_backup = fs::read_dir(dir.path())
            .expect("read dir")
            .filter_map(Result::ok)
            .any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("settings.json.corrupt.")
            });
        assert!(has_backup, "expected backup of corrupted settings file");
    }

    #[test]
    fn rejects_out_of_bounds_cache_and_prefetch_values() {
        let dir = tempdir().expect("tempdir");
        let store = SettingsStore::new(dir.path()).expect("init store");

        let too_small_cache = AppSettings {
            max_thumb_cache_mb: 64,
            ..AppSettings::default()
        };
        assert!(store.update(too_small_cache).is_err());

        let too_large_cache = AppSettings {
            max_thumb_cache_mb: 8192,
            ..AppSettings::default()
        };
        assert!(store.update(too_large_cache).is_err());

        let bad_prefetch = AppSettings {
            prefetch_budget_mb: 1024,
            ..AppSettings::default()
        };
        assert!(store.update(bad_prefetch).is_err());

        // Original defaults remain untouched after rejected updates.
        assert_eq!(store.get(), AppSettings::default());
    }

    #[test]
    fn sanitizes_only_out_of_bounds_field_preserving_other_settings() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join(SETTINGS_FILE_NAME);
        let raw = r#"{
            "schemaVersion": 1,
            "settings": {
                "theme": "light",
                "accent": "emerald",
                "gridDensity": "compact",
                "folderViewMode": "list",
                "defaultReadingMode": "webtoon",
                "defaultReadingDirection": "ltr",
                "defaultFitMode": "width",
                "isolateCover": false,
                "openViewerFullscreen": true,
                "maxThumbCacheMb": 999999,
                "prefetchEnabled": false,
                "prefetchBudgetMb": 128,
                "autoCheckUpdates": false,
                "watchLibraries": false
            },
            "quickCopyDir": "D:\\QuickCopy"
        }"#;
        fs::write(&file, raw).expect("write settings");

        let store = SettingsStore::new(dir.path()).expect("load sanitized settings");
        let loaded = store.get();
        assert_eq!(loaded.theme, ThemeMode::Light);
        assert_eq!(loaded.accent, AccentColor::Emerald);
        assert_eq!(loaded.prefetch_budget_mb, 128);
        assert_eq!(loaded.max_thumb_cache_mb, DEFAULT_THUMB_CACHE_MB);
        assert_eq!(
            store.quick_copy_destination(),
            Some(PathBuf::from(r"D:\QuickCopy"))
        );

        // UNC network paths in settings.json must be rejected on load (SHI-105)
        let unc_raw = raw.replace(r"D:\\QuickCopy", r"\\\\evil-server\\share");
        fs::write(&file, unc_raw).expect("write unc settings");
        let unc_store = SettingsStore::new(dir.path()).expect("load unc settings");
        assert_eq!(unc_store.quick_copy_destination(), None);
    }
}
