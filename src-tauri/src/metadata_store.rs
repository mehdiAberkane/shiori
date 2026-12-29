use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::models::ReadingProgress;

pub const METADATA_FILE_NAME: &str = "metadata.json";
const LEGACY_PROGRESS_FILE_NAME: &str = "reading-progress.json";
pub const METADATA_SCHEMA_VERSION: u32 = 2;
pub const BACKUP_FORMAT_TAG: &str = "shiori-metadata-backup";
pub const BACKUP_SCHEMA_VERSION: u32 = 1;
pub const MAX_BACKUP_FILE_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_ROLLING_BACKUPS: usize = 5;
pub const MAX_TAGS_PER_FOLDER: usize = 32;
pub const MAX_TAG_LEN_CHARS: usize = 48;
pub const MAX_BOOKMARK_NOTE_CHARS: usize = 500;
const BACKUPS_DIR_NAME: &str = "backups";
const FINGERPRINT_SAMPLE_COUNT: usize = 8;
const DEFAULT_FLUSH_COALESCE_INTERVAL: Duration = Duration::from_millis(800);
static BACKUP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub folder_count: usize,
    pub bookmark_count: usize,
    pub exported_at_ms: u64,
}

/// Warning surfaced to the user when `metadata.json` could not be loaded cleanly at startup (SHI-85).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataLoadWarning {
    /// `"io_error"`, `"newer_version"`, or `"corrupt"`.
    pub kind: String,
    pub message: String,
    pub has_backup: bool,
    pub writes_blocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetadataBackupV1 {
    format: String,
    version: u32,
    exported_at_ms: u64,
    folders: HashMap<String, FolderMetadata>,
    #[serde(default)]
    preferences: HashMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBookmark {
    pub folder_id: String,
    pub page_index: usize,
    pub image_id: String,
    pub folder_name: String,
    pub library_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub created_at_ms: u64,
}

fn default_scaling_filter() -> String {
    "smooth".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesReadingPreferences {
    pub reading_mode: String,
    pub reading_direction: String,
    pub fit_mode: String,
    pub isolate_cover: bool,
    #[serde(default = "default_scaling_filter")]
    pub scaling_filter: String,
}

impl SeriesReadingPreferences {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.reading_mode.as_str(), "single" | "double" | "webtoon") {
            return Err(format!("invalid reading mode: {}", self.reading_mode));
        }
        if !matches!(self.reading_direction.as_str(), "rtl" | "ltr") {
            return Err(format!(
                "invalid reading direction: {}",
                self.reading_direction
            ));
        }
        if !matches!(
            self.fit_mode.as_str(),
            "contain" | "width" | "height" | "actual"
        ) {
            return Err(format!("invalid fit mode: {}", self.fit_mode));
        }
        if !matches!(
            self.scaling_filter.as_str(),
            "smooth" | "crisp" | "pixelated"
        ) {
            return Err(format!("invalid scaling filter: {}", self.scaling_filter));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderMetadata {
    pub folder_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<ReadingProgress>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<u8>,
    #[serde(default)]
    pub bookmarks: Vec<PageBookmark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_cover_image_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_cover_image_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_preferences: Option<SeriesReadingPreferences>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

impl FolderMetadata {
    fn new_empty(folder_id: String, now_ms: u64) -> Self {
        Self {
            folder_id,
            fingerprint: None,
            progress: None,
            favorite: false,
            tags: Vec::new(),
            rating: None,
            bookmarks: Vec::new(),
            custom_cover_image_id: None,
            custom_cover_image_name: None,
            reading_preferences: None,
            updated_at_ms: now_ms,
        }
    }

    fn is_meaningful(&self) -> bool {
        self.progress.is_some()
            || self.favorite
            || !self.tags.is_empty()
            || self.rating.is_some()
            || !self.bookmarks.is_empty()
            || self.custom_cover_image_id.is_some()
            || self.reading_preferences.is_some()
    }
}

fn rebind_folder_metadata_id(record: &mut FolderMetadata, new_folder_id: &str) {
    record.folder_id = new_folder_id.to_string();
    if let Some(ref mut prog) = record.progress {
        prog.folder_id = new_folder_id.to_string();
    }
    for bm in &mut record.bookmarks {
        bm.folder_id = new_folder_id.to_string();
    }
}

/// Remaps `custom_cover_image_id` (via filename) and updates bookmark `folder_name` +
/// `image_id` (via `page_index`) when a folder is scanned or migrated after a rename/move (SHI-98).
fn reconcile_record_image_refs(
    record: &mut FolderMetadata,
    item: &ScannedFolderFingerprint,
) -> bool {
    let mut changed = false;

    if !item.images.is_empty() {
        // Populate or remap custom cover image ID using its filename
        if let Some(ref cover_id) = record.custom_cover_image_id {
            if let Some((_, name)) = item.images.iter().find(|(id, _)| id == cover_id) {
                if record.custom_cover_image_name.as_deref() != Some(name.as_str()) {
                    record.custom_cover_image_name = Some(name.clone());
                    changed = true;
                }
            } else if let Some(ref cover_name) = record.custom_cover_image_name
                && let Some((new_id, _)) = item.images.iter().find(|(_, name)| name == cover_name)
                && record.custom_cover_image_id.as_deref() != Some(new_id.as_str())
            {
                record.custom_cover_image_id = Some(new_id.clone());
                changed = true;
            }
        }

        // Update bookmark folder_name and image_id for each bookmarked page
        for bm in &mut record.bookmarks {
            if !item.folder_name.is_empty() && bm.folder_name != item.folder_name {
                bm.folder_name.clone_from(&item.folder_name);
                changed = true;
            }
            if let Some((new_img_id, _)) = item.images.get(bm.page_index)
                && bm.image_id != *new_img_id
            {
                bm.image_id.clone_from(new_img_id);
                changed = true;
            }
        }
    } else if !item.folder_name.is_empty() {
        for bm in &mut record.bookmarks {
            if bm.folder_name != item.folder_name {
                bm.folder_name.clone_from(&item.folder_name);
                changed = true;
            }
        }
    }

    changed
}

/// Merges an orphaned or relocated `old` metadata record into `dst` without losing
/// progress, favorites, tags, ratings, custom covers, or bookmarks (SHI-84).
fn merge_folder_metadata(dst: &mut FolderMetadata, old: FolderMetadata) {
    let target_id = dst.folder_id.clone();

    if dst.fingerprint.is_none() {
        dst.fingerprint = old.fingerprint;
    }

    match (&mut dst.progress, old.progress) {
        (None, Some(mut old_prog)) => {
            old_prog.folder_id.clone_from(&target_id);
            dst.progress = Some(old_prog);
        }
        (Some(dst_prog), Some(mut old_prog)) if old_prog.updated_at_ms > dst_prog.updated_at_ms => {
            old_prog.folder_id.clone_from(&target_id);
            *dst_prog = old_prog;
        }
        (Some(_), Some(_)) => {}
        _ => {}
    }

    dst.favorite = dst.favorite || old.favorite;

    if !old.tags.is_empty() {
        dst.tags.extend(old.tags);
        dst.tags.sort();
        dst.tags.dedup();
    }

    if dst.rating.is_none() {
        dst.rating = old.rating;
    }

    if dst.custom_cover_image_id.is_none() {
        dst.custom_cover_image_id = old.custom_cover_image_id;
    }

    if dst.reading_preferences.is_none() {
        dst.reading_preferences = old.reading_preferences;
    }

    for mut bm in old.bookmarks {
        bm.folder_id.clone_from(&target_id);
        let duplicate = dst.bookmarks.iter().any(|existing| {
            existing.page_index == bm.page_index && existing.image_id == bm.image_id
        });
        if !duplicate {
            dst.bookmarks.push(bm);
        }
    }
    dst.bookmarks.sort_by_key(|b| b.page_index);

    dst.updated_at_ms = dst.updated_at_ms.max(old.updated_at_ms);
}

/// Lightweight input used to compute a path-independent content fingerprint for a folder.
pub struct ImageFingerprintPart<'a> {
    pub name: &'a str,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

/// Descriptor passed by `CatalogService` after a library scan to reconcile renamed/moved folders.
#[derive(Debug, Clone)]
pub struct ScannedFolderFingerprint {
    pub folder_id: String,
    pub fingerprint: Option<String>,
    pub folder_name: String,
    pub images: Vec<(String, String)>,
}

/// Computes a deterministic, path-independent fingerprint (`fp_<24 hex>`) from a folder's
/// image count and first `FINGERPRINT_SAMPLE_COUNT` images (name, size, mtime).
/// Returns `None` for empty folders.
#[must_use]
pub fn compute_folder_fingerprint(images: &[ImageFingerprintPart<'_>]) -> Option<String> {
    if images.is_empty() {
        return None;
    }
    let mut hasher = Sha256::new();
    hasher.update(b"shiori-fp-v1:");
    hasher.update((images.len() as u64).to_le_bytes());
    for img in images.iter().take(FINGERPRINT_SAMPLE_COUNT) {
        hasher.update(b"|");
        hasher.update(img.name.as_bytes());
        hasher.update(b":");
        hasher.update(img.size_bytes.to_le_bytes());
        hasher.update(b":");
        hasher.update(img.modified_ms.to_le_bytes());
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(27);
    out.push_str("fp_");
    for byte in &digest[..12] {
        use std::fmt::Write;
        let _ = write!(out, "{byte:02x}");
    }
    Some(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedMetadataV2 {
    version: u32,
    folders: HashMap<String, FolderMetadata>,
    #[serde(default)]
    preferences: HashMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyProgressFileV1 {
    version: u32,
    entries: HashMap<String, ReadingProgress>,
}

struct MetadataState {
    folders: HashMap<String, FolderMetadata>,
    preferences: HashMap<String, serde_json::Value>,
    known_fingerprints: HashMap<String, String>,
    known_images_by_folder: HashMap<String, Vec<(String, String)>>,
    dirty: bool,
    last_flush: Instant,
    writes_blocked: bool,
    load_warning: Option<MetadataLoadWarning>,
}

impl MetadataState {
    fn get_or_create_folder(&mut self, folder_id: &str, now_ms: u64) -> &mut FolderMetadata {
        let known_fp = self.known_fingerprints.get(folder_id).cloned();
        let record = self
            .folders
            .entry(folder_id.to_string())
            .or_insert_with(|| FolderMetadata::new_empty(folder_id.to_string(), now_ms));
        if record.fingerprint.is_none() && known_fp.is_some() {
            record.fingerprint = known_fp;
        }
        record
    }
}

enum FlushSignal {
    Dirty,
    Shutdown,
}

/// Unified, versioned, atomic metadata store for reading progress, favorites, tags, ratings,
/// and global preferences.
///
/// Supports numbered schema migrations (`v0` legacy `reading-progress.json` -> `v1` -> `v2`),
/// automatic backup of corrupted files, path-independent folder reconciliation across renames
/// and moves, and trailing-edge coalesced background disk writes (SHI-53).
pub struct MetadataStore {
    file_path: Arc<PathBuf>,
    coalesce_interval: Duration,
    state: Arc<RwLock<MetadataState>>,
    write_lock: Arc<std::sync::Mutex<()>>,
    flush_count: Arc<AtomicUsize>,
    session_backup_done: Arc<AtomicBool>,
    flush_tx: Option<mpsc::Sender<FlushSignal>>,
}

static METADATA_TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn flush_shared_state(
    file_path: &Path,
    state: &RwLock<MetadataState>,
    write_lock: &std::sync::Mutex<()>,
    flush_count: &AtomicUsize,
    session_backup_done: &AtomicBool,
) -> Result<(), String> {
    // Serialize snapshot + disk write so concurrent flushes can never reorder
    // an older snapshot over a newer one or race on the same file (SHI-95).
    let _io_guard = write_lock.lock().expect("metadata write lock poisoned");
    let payload = {
        let mut guard = state.write().expect("metadata lock poisoned");
        if guard.writes_blocked {
            guard.dirty = false;
            return Err(
                "metadata writes are paused to protect unreadable metadata.json".to_string(),
            );
        }
        if !guard.dirty {
            return Ok(());
        }
        guard.dirty = false;
        guard.last_flush = Instant::now();
        PersistedMetadataV2 {
            version: METADATA_SCHEMA_VERSION,
            folders: guard.folders.clone(),
            preferences: guard.preferences.clone(),
        }
    };
    if let Err(err) = save_metadata_atomic(file_path, &payload, Some(session_backup_done)) {
        // Restore dirty flag so a subsequent flush retries the failed write (SHI-95).
        let mut guard = state.write().expect("metadata lock poisoned");
        guard.dirty = true;
        return Err(err);
    }
    flush_count.fetch_add(1, Ordering::Relaxed);
    Ok(())
}

impl Drop for MetadataStore {
    fn drop(&mut self) {
        if let Some(ref tx) = self.flush_tx {
            let _ = tx.send(FlushSignal::Shutdown);
        }
        let _ = self.flush();
    }
}

impl MetadataStore {
    /// Initializes the metadata store in `data_dir`, running any needed schema migration
    /// and backing up corrupted files cleanly so startup never fails.
    ///
    /// # Errors
    ///
    /// Returns an error if `data_dir` cannot be created.
    pub fn new(data_dir: &Path) -> Result<Self, String> {
        Self::with_coalesce_interval(data_dir, DEFAULT_FLUSH_COALESCE_INTERVAL)
    }

    /// Initializes the metadata store with a custom write-coalescing interval (useful in tests).
    ///
    /// # Errors
    ///
    /// Returns an error if `data_dir` cannot be created.
    pub fn with_coalesce_interval(
        data_dir: &Path,
        coalesce_interval: Duration,
    ) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create metadata data directory: {e}"))?;

        let file_path = Arc::new(data_dir.join(METADATA_FILE_NAME));
        let legacy_path = data_dir.join(LEGACY_PROGRESS_FILE_NAME);

        let loaded = load_or_migrate(&file_path, &legacy_path);

        let state = Arc::new(RwLock::new(MetadataState {
            folders: loaded.folders,
            preferences: loaded.preferences,
            known_fingerprints: HashMap::new(),
            known_images_by_folder: HashMap::new(),
            dirty: loaded.needs_initial_save,
            last_flush: Instant::now()
                .checked_sub(coalesce_interval)
                .unwrap_or_else(Instant::now),
            writes_blocked: loaded.writes_blocked,
            load_warning: loaded.load_warning,
        }));
        let write_lock = Arc::new(std::sync::Mutex::new(()));
        let flush_count = Arc::new(AtomicUsize::new(0));
        let session_backup_done = Arc::new(AtomicBool::new(false));

        let flush_tx = if coalesce_interval > Duration::ZERO {
            let (tx, rx) = mpsc::channel::<FlushSignal>();
            let bg_path = Arc::clone(&file_path);
            let bg_state = Arc::clone(&state);
            let bg_write_lock = Arc::clone(&write_lock);
            let bg_count = Arc::clone(&flush_count);
            let bg_backup_done = Arc::clone(&session_backup_done);
            let _ = std::thread::Builder::new()
                .name("shiori-metadata-flusher".to_string())
                .spawn(move || {
                    // Trailing-edge debounce: wait `coalesce_interval` after the LAST change
                    // before writing `metadata.json` to disk (SHI-53).
                    while let Ok(sig) = rx.recv() {
                        match sig {
                            FlushSignal::Shutdown => break,
                            FlushSignal::Dirty => {
                                let mut shutdown = false;
                                loop {
                                    match rx.recv_timeout(coalesce_interval) {
                                        Ok(FlushSignal::Dirty) => continue,
                                        Ok(FlushSignal::Shutdown)
                                        | Err(mpsc::RecvTimeoutError::Disconnected) => {
                                            shutdown = true;
                                            break;
                                        }
                                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                                    }
                                }
                                let _ = flush_shared_state(
                                    &bg_path,
                                    &bg_state,
                                    &bg_write_lock,
                                    &bg_count,
                                    &bg_backup_done,
                                );
                                if shutdown {
                                    break;
                                }
                            }
                        }
                    }
                });
            Some(tx)
        } else {
            None
        };

        let store = Self {
            file_path,
            coalesce_interval,
            state,
            write_lock,
            flush_count,
            session_backup_done,
            flush_tx,
        };

        if loaded.needs_initial_save {
            let _ = store.flush();
        }

        Ok(store)
    }

    /// Returns any startup load warning (unreadable, newer schema, or quarantined corrupt file).
    #[must_use]
    pub fn load_warning(&self) -> Option<MetadataLoadWarning> {
        self.state
            .read()
            .expect("metadata lock poisoned")
            .load_warning
            .clone()
    }

    /// Returns whether disk writes are currently paused to protect an unreadable/newer `metadata.json`.
    #[must_use]
    pub fn writes_blocked(&self) -> bool {
        self.state
            .read()
            .expect("metadata lock poisoned")
            .writes_blocked
    }

    /// Dismisses the startup warning banner. If the corrupt file was safely quarantined
    /// (i.e. `metadata.json` no longer exists on disk), unblocks writes so the user can
    /// continue fresh; if a protected file is still present (`io_error` / `newer_version`),
    /// writes remain blocked to prevent overwriting it.
    pub fn dismiss_load_warning(&self) {
        let mut guard = self.state.write().expect("metadata lock poisoned");
        guard.load_warning = None;
        if guard.writes_blocked && !self.file_path.exists() {
            guard.writes_blocked = false;
        }
    }

    /// Restores the most recent valid rolling backup from `<data_dir>/backups/metadata-*.json`,
    /// lifts any write block, clears the load warning, and commits `metadata.json` atomically.
    ///
    /// # Errors
    ///
    /// Returns an error if no valid rolling backup exists or if saving fails.
    pub fn restore_latest_rolling_backup(&self) -> Result<BackupSummary, String> {
        let Some(data_dir) = self.file_path.parent() else {
            return Err("unable to resolve metadata directory".to_string());
        };
        let backups = list_rolling_backup_paths(data_dir);
        let mut restored: Option<PersistedMetadataV2> = None;
        for candidate in backups.into_iter().rev() {
            let Ok(raw) = fs::read_to_string(&candidate) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                continue;
            };
            let version = val
                .get("version")
                .and_then(serde_json::Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            if matches!(version, Some(1 | METADATA_SCHEMA_VERSION))
                && let Ok(parsed) = serde_json::from_value::<PersistedMetadataV2>(val)
            {
                restored = Some(parsed);
                break;
            }
        }

        let parsed =
            restored.ok_or_else(|| "aucune sauvegarde automatique valide trouvée".to_string())?;
        let folder_count = parsed.folders.len();
        let bookmark_count = parsed.folders.values().map(|f| f.bookmarks.len()).sum();

        // Commit directly without triggering another rolling backup rotation
        save_metadata_atomic(&self.file_path, &parsed, None)?;
        self.flush_count.fetch_add(1, Ordering::Relaxed);

        {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            guard.folders = parsed.folders;
            guard.preferences = parsed.preferences;
            guard.dirty = false;
            guard.writes_blocked = false;
            guard.load_warning = None;
            guard.last_flush = Instant::now();
        }

        Ok(BackupSummary {
            folder_count,
            bookmark_count,
            exported_at_ms: now_epoch_ms(),
        })
    }

    /// Returns the total number of atomic disk writes performed by this store instance.
    #[must_use]
    pub fn flush_count(&self) -> usize {
        self.flush_count.load(Ordering::Relaxed)
    }

    /// Forces an immediate atomic disk write if any changes are pending.
    ///
    /// # Errors
    ///
    /// Returns an error if serialization or atomic file replacement fails.
    pub fn flush(&self) -> Result<(), String> {
        flush_shared_state(
            &self.file_path,
            &self.state,
            &self.write_lock,
            &self.flush_count,
            &self.session_backup_done,
        )
    }

    fn mark_dirty_and_maybe_flush(&self, force: bool) -> Result<(), String> {
        {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            guard.dirty = true;
        }
        if force || self.coalesce_interval == Duration::ZERO {
            self.flush()?;
        } else if let Some(ref tx) = self.flush_tx {
            let _ = tx.send(FlushSignal::Dirty);
        } else {
            self.flush()?;
        }
        Ok(())
    }

    /// Returns a snapshot of all reading progress entries keyed by `folder_id`.
    #[must_use]
    pub fn list_reading_progress(&self) -> HashMap<String, ReadingProgress> {
        let guard = self.state.read().expect("metadata lock poisoned");
        guard
            .folders
            .iter()
            .filter_map(|(id, meta)| meta.progress.clone().map(|p| (id.clone(), p)))
            .collect()
    }

    /// Updates reading progress for `folder_id` (coalesced write to avoid writing on every page).
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or disk persistence fails.
    pub fn update_progress(
        &self,
        folder_id: &str,
        page_index: usize,
        total_pages: usize,
    ) -> Result<ReadingProgress, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        let clamped_page = if total_pages > 0 {
            page_index.min(total_pages - 1)
        } else {
            0
        };
        let now = now_epoch_ms();
        let entry = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let record = guard.get_or_create_folder(folder_id, now);
            // Completed status is sticky: browsing/rereading a finished chapter never
            // resets `completed` to false (only explicit `set_read_status(..., false)` does, SHI-90).
            let was_completed = record.progress.as_ref().is_some_and(|p| p.completed);
            let completed = was_completed || (total_pages > 0 && clamped_page + 1 >= total_pages);
            let entry = ReadingProgress {
                folder_id: folder_id.to_string(),
                last_page_index: clamped_page,
                total_pages,
                completed,
                updated_at_ms: now,
            };
            record.progress = Some(entry.clone());
            record.updated_at_ms = now;
            entry
        };

        // Coalesced write (non-forced unless interval elapsed; Drop guarantees flush on shutdown)
        self.mark_dirty_and_maybe_flush(false)?;
        Ok(entry)
    }

    /// Manually marks a folder as read or unread and flushes immediately.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or disk persistence fails.
    pub fn set_read_status(
        &self,
        folder_id: &str,
        total_pages: usize,
        read: bool,
    ) -> Result<Option<ReadingProgress>, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        let now = now_epoch_ms();
        let result = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            if read {
                let entry = ReadingProgress {
                    folder_id: folder_id.to_string(),
                    last_page_index: total_pages.saturating_sub(1),
                    total_pages,
                    completed: true,
                    updated_at_ms: now,
                };
                let record = guard.get_or_create_folder(folder_id, now);
                record.progress = Some(entry.clone());
                record.updated_at_ms = now;
                Some(entry)
            } else {
                if let Some(record) = guard.folders.get_mut(folder_id) {
                    record.progress = None;
                    record.updated_at_ms = now;
                    if !record.is_meaningful() && record.fingerprint.is_none() {
                        guard.folders.remove(folder_id);
                    }
                }
                None
            }
        };

        self.mark_dirty_and_maybe_flush(true)?;
        Ok(result)
    }

    /// Returns all persisted folder metadata records.
    #[must_use]
    pub fn list_all_metadata(&self) -> HashMap<String, FolderMetadata> {
        self.state
            .read()
            .expect("metadata lock poisoned")
            .folders
            .clone()
    }

    /// Returns only `(folder_id -> custom_cover_image_id)` entries without cloning the full
    /// metadata table (SHI-147).
    #[must_use]
    pub fn custom_covers_map(&self) -> HashMap<String, String> {
        let guard = self.state.read().expect("metadata lock poisoned");
        let mut covers = HashMap::new();
        for (folder_id, meta) in &guard.folders {
            if let Some(ref custom_id) = meta.custom_cover_image_id {
                covers.insert(folder_id.clone(), custom_id.clone());
            }
        }
        covers
    }

    /// Returns all folder identifiers currently marked as favorites.
    #[must_use]
    pub fn list_favorite_folder_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .state
            .read()
            .expect("metadata lock poisoned")
            .folders
            .iter()
            .filter(|(_, meta)| meta.favorite)
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        ids
    }

    /// Returns metadata for a specific folder if present.
    #[must_use]
    pub fn get_folder_metadata(&self, folder_id: &str) -> Option<FolderMetadata> {
        self.state
            .read()
            .expect("metadata lock poisoned")
            .folders
            .get(folder_id)
            .cloned()
    }

    /// Toggles the favorite flag for `folder_id`.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or persistence fails.
    pub fn set_favorite(&self, folder_id: &str, favorite: bool) -> Result<FolderMetadata, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        let now = now_epoch_ms();
        let updated = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let record = guard.get_or_create_folder(folder_id, now);
            record.favorite = favorite;
            record.updated_at_ms = now;
            record.clone()
        };
        self.mark_dirty_and_maybe_flush(true)?;
        Ok(updated)
    }

    /// Sets normalized, deduplicated tags for `folder_id`.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or persistence fails.
    pub fn set_tags(&self, folder_id: &str, tags: Vec<String>) -> Result<FolderMetadata, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        let mut normalized: Vec<String> = tags
            .into_iter()
            .map(|t| t.trim().chars().take(MAX_TAG_LEN_CHARS).collect::<String>())
            .filter(|t| !t.is_empty())
            .collect();
        normalized.sort();
        normalized.dedup();
        normalized.truncate(MAX_TAGS_PER_FOLDER);

        let now = now_epoch_ms();
        let updated = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let record = guard.get_or_create_folder(folder_id, now);
            record.tags = normalized;
            record.updated_at_ms = now;
            record.clone()
        };
        self.mark_dirty_and_maybe_flush(true)?;
        Ok(updated)
    }

    /// Sets or clears a 1..=5 star rating for `folder_id`.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty, `rating` is outside `1..=5`, or persistence fails.
    pub fn set_rating(
        &self,
        folder_id: &str,
        rating: Option<u8>,
    ) -> Result<FolderMetadata, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        if let Some(r) = rating
            && !(1..=5).contains(&r)
        {
            return Err("rating must be between 1 and 5".to_string());
        }
        let now = now_epoch_ms();
        let updated = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let record = guard.get_or_create_folder(folder_id, now);
            record.rating = rating;
            record.updated_at_ms = now;
            record.clone()
        };
        self.mark_dirty_and_maybe_flush(true)?;
        Ok(updated)
    }

    /// Sets or clears a custom cover image identifier for `folder_id` and persists immediately.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or persistence fails.
    pub fn set_custom_cover(
        &self,
        folder_id: &str,
        image_id: Option<String>,
    ) -> Result<FolderMetadata, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        let now = now_epoch_ms();
        let cleaned = image_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        if let Some(ref cid) = cleaned
            && !is_safe_identifier(cid)
        {
            return Err("invalid image identifier".to_string());
        }
        let updated = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let known_cover_name = cleaned.as_ref().and_then(|cid| {
                guard
                    .known_images_by_folder
                    .get(folder_id)
                    .and_then(|imgs| imgs.iter().find(|(id, _)| id == cid))
                    .map(|(_, name)| name.clone())
            });
            let record = guard.get_or_create_folder(folder_id, now);
            record.custom_cover_image_id = cleaned;
            record.custom_cover_image_name = known_cover_name;
            record.updated_at_ms = now;
            let snapshot = record.clone();
            if !record.is_meaningful() {
                guard.folders.remove(folder_id);
            }
            snapshot
        };
        self.mark_dirty_and_maybe_flush(true)?;
        Ok(updated)
    }

    /// Sets or clears per-series reading preferences for `folder_id` and persists immediately (SHI-122).
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` or preference values are invalid, or if persistence fails.
    pub fn set_reading_preferences(
        &self,
        folder_id: &str,
        preferences: Option<SeriesReadingPreferences>,
    ) -> Result<FolderMetadata, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        if let Some(ref prefs) = preferences {
            prefs.validate()?;
        }
        let now = now_epoch_ms();
        let updated = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let record = guard.get_or_create_folder(folder_id, now);
            record.reading_preferences = preferences;
            record.updated_at_ms = now;
            let snapshot = record.clone();
            if !record.is_meaningful() {
                guard.folders.remove(folder_id);
            }
            snapshot
        };
        self.mark_dirty_and_maybe_flush(true)?;
        Ok(updated)
    }

    /// Lists all persisted page bookmarks across all folders, newest first.
    #[must_use]
    pub fn list_bookmarks(&self) -> Vec<PageBookmark> {
        let mut all: Vec<PageBookmark> = self
            .state
            .read()
            .expect("metadata lock poisoned")
            .folders
            .values()
            .flat_map(|record| record.bookmarks.iter().cloned())
            .collect();
        all.sort_by(|a, b| {
            b.created_at_ms
                .cmp(&a.created_at_ms)
                .then_with(|| a.folder_name.cmp(&b.folder_name))
                .then_with(|| a.page_index.cmp(&b.page_index))
        });
        all
    }

    /// Creates or updates a page bookmark on `(folder_id, page_index)`.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` or `image_id` is empty, or if persistence fails.
    pub fn upsert_bookmark(&self, mut bookmark: PageBookmark) -> Result<PageBookmark, String> {
        if !is_safe_identifier(&bookmark.folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        if !is_safe_identifier(&bookmark.image_id) {
            return Err("invalid image identifier".to_string());
        }
        bookmark.note = bookmark
            .note
            .map(|n| {
                n.trim()
                    .chars()
                    .take(MAX_BOOKMARK_NOTE_CHARS)
                    .collect::<String>()
            })
            .filter(|n| !n.is_empty());

        let now = now_epoch_ms();
        let saved = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            let record = guard.get_or_create_folder(&bookmark.folder_id, now);

            if let Some(existing) = record
                .bookmarks
                .iter_mut()
                .find(|b| b.page_index == bookmark.page_index)
            {
                if bookmark.created_at_ms == 0 {
                    bookmark.created_at_ms = existing.created_at_ms;
                }
                *existing = bookmark.clone();
            } else {
                if bookmark.created_at_ms == 0 {
                    bookmark.created_at_ms = now;
                }
                record.bookmarks.push(bookmark.clone());
                record.bookmarks.sort_by_key(|b| b.page_index);
            }
            record.updated_at_ms = now;
            bookmark
        };
        self.mark_dirty_and_maybe_flush(true)?;
        Ok(saved)
    }

    /// Removes the bookmark on `(folder_id, page_index)`, returning whether one was removed.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or if persistence fails.
    pub fn remove_bookmark(&self, folder_id: &str, page_index: usize) -> Result<bool, String> {
        if !is_safe_identifier(folder_id) {
            return Err("invalid folder identifier".to_string());
        }
        let now = now_epoch_ms();
        let removed = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            if let Some(record) = guard.folders.get_mut(folder_id) {
                let before = record.bookmarks.len();
                record.bookmarks.retain(|b| b.page_index != page_index);
                let changed = record.bookmarks.len() != before;
                if changed {
                    record.updated_at_ms = now;
                }
                changed
            } else {
                false
            }
        };
        if removed {
            self.mark_dirty_and_maybe_flush(true)?;
        }
        Ok(removed)
    }

    /// Reads a global preference value by key.
    #[must_use]
    pub fn get_preference(&self, key: &str) -> Option<serde_json::Value> {
        self.state
            .read()
            .expect("metadata lock poisoned")
            .preferences
            .get(key)
            .cloned()
    }

    /// Lists all persisted global preferences.
    #[must_use]
    pub fn list_preferences(&self) -> HashMap<String, serde_json::Value> {
        self.state
            .read()
            .expect("metadata lock poisoned")
            .preferences
            .clone()
    }

    /// Writes a global preference value by key.
    ///
    /// # Errors
    ///
    /// Returns an error if `key` is empty or persistence fails.
    pub fn set_preference(&self, key: &str, value: serde_json::Value) -> Result<(), String> {
        if key.is_empty() {
            return Err("preference key cannot be empty".to_string());
        }
        {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            guard.preferences.insert(key.to_string(), value);
        }
        self.mark_dirty_and_maybe_flush(true)
    }

    /// Reconciles scanned folders against persisted metadata using content fingerprints.
    ///
    /// Conflict resolution rule:
    /// 1. Any folder whose `folder_id` already exists in the store keeps its own metadata
    ///    and simply refreshes its stored fingerprint.
    /// 2. Any newly seen `folder_id` with a non-empty fingerprint looks for orphaned records
    ///    (old `folder_id`s absent from `all_active_folder_ids`) carrying the same fingerprint.
    ///    If multiple orphaned candidates share the same fingerprint, the most recently updated
    ///    (`updated_at_ms`) wins. Its metadata is migrated to the new `folder_id`.
    ///
    /// Returns the number of folders whose metadata was migrated after a rename or move.
    pub fn reconcile_folders(
        &self,
        scanned: &[ScannedFolderFingerprint],
        all_active_folder_ids: &HashSet<String>,
    ) -> usize {
        let mut migrated = 0usize;
        let mut changed = false;

        {
            let mut guard = self.state.write().expect("metadata lock poisoned");

            // Step 1: cache known fingerprints & image maps for all scanned folders (SHI-84, SHI-98)
            // and refresh stored fingerprints + image references for already-known folder_ids
            for item in scanned {
                if let Some(ref fp) = item.fingerprint {
                    guard
                        .known_fingerprints
                        .insert(item.folder_id.clone(), fp.clone());
                }
                if !item.images.is_empty() {
                    guard
                        .known_images_by_folder
                        .insert(item.folder_id.clone(), item.images.clone());
                }
                if let Some(record) = guard.folders.get_mut(&item.folder_id) {
                    if item.fingerprint.is_some() && record.fingerprint != item.fingerprint {
                        record.fingerprint.clone_from(&item.fingerprint);
                        changed = true;
                    }
                    if reconcile_record_image_refs(record, item) {
                        changed = true;
                    }
                }
            }

            // Step 2: index orphaned meaningful records by fingerprint (picking latest updated_at_ms on conflict)
            let mut orphan_by_fp: HashMap<String, (String, u64)> = HashMap::new();
            for (old_id, record) in &guard.folders {
                if all_active_folder_ids.contains(old_id) || !record.is_meaningful() {
                    continue;
                }
                if let Some(ref fp) = record.fingerprint {
                    let replace = orphan_by_fp
                        .get(fp)
                        .is_none_or(|(_, prev_ts)| record.updated_at_ms > *prev_ts);
                    if replace {
                        orphan_by_fp.insert(fp.clone(), (old_id.clone(), record.updated_at_ms));
                    }
                }
            }

            // Step 3: migrate or merge matched orphans into discovered folder_ids (SHI-84)
            for item in scanned {
                let Some(ref fp) = item.fingerprint else {
                    continue;
                };
                let Some((old_id, _)) = orphan_by_fp.remove(fp) else {
                    continue;
                };
                if old_id == item.folder_id {
                    continue;
                }
                if let Some(mut old_record) = guard.folders.remove(&old_id) {
                    if let Some(existing) = guard.folders.get_mut(&item.folder_id) {
                        merge_folder_metadata(existing, old_record);
                        reconcile_record_image_refs(existing, item);
                    } else {
                        rebind_folder_metadata_id(&mut old_record, &item.folder_id);
                        reconcile_record_image_refs(&mut old_record, item);
                        guard.folders.insert(item.folder_id.clone(), old_record);
                    }
                    migrated += 1;
                    changed = true;
                }
            }

            if changed {
                guard.dirty = true;
            }
        }

        if changed {
            let _ = self.flush();
        }
        migrated
    }

    /// Explicitly transfers metadata from `old_folder_id` to `new_folder_id` (used when
    /// Shiori itself renames or moves a folder via SHI-7).
    pub fn relocate_folder_id(&self, old_folder_id: &str, new_folder_id: &str) {
        self.relocate_folder_ids(&[(old_folder_id.to_string(), new_folder_id.to_string())]);
    }

    /// Batch-transfers (and merges if needed) metadata for a folder and all of its
    /// descendants in a single lock acquisition and disk flush (SHI-84).
    pub fn relocate_folder_ids(&self, pairs: &[(String, String)]) {
        let mut moved_any = false;
        {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            for (old_id, new_id) in pairs {
                if old_id == new_id {
                    continue;
                }
                if let Some(fp) = guard.known_fingerprints.remove(old_id) {
                    guard.known_fingerprints.insert(new_id.clone(), fp);
                }
                if let Some(mut record) = guard.folders.remove(old_id) {
                    if let Some(existing) = guard.folders.get_mut(new_id) {
                        merge_folder_metadata(existing, record);
                    } else {
                        rebind_folder_metadata_id(&mut record, new_id);
                        guard.folders.insert(new_id.clone(), record);
                    }
                    guard.dirty = true;
                    moved_any = true;
                }
            }
        }
        if moved_any {
            let _ = self.flush();
        }
    }

    /// Clones reading progress, favorites, tags, rating and bookmarks from `source_folder_id`
    /// onto `target_folder_id` (used when converting a folder to CBZ or extracting an archive).
    pub fn clone_folder_metadata(&self, source_folder_id: &str, target_folder_id: &str) {
        if source_folder_id == target_folder_id {
            return;
        }
        let cloned = {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            if let Some(mut record) = guard.folders.get(source_folder_id).cloned() {
                record.folder_id = target_folder_id.to_string();
                if let Some(ref mut prog) = record.progress {
                    prog.folder_id = target_folder_id.to_string();
                }
                for bm in &mut record.bookmarks {
                    bm.folder_id = target_folder_id.to_string();
                }
                guard.folders.insert(target_folder_id.to_string(), record);
                guard.dirty = true;
                true
            } else {
                false
            }
        };
        if cloned {
            let _ = self.flush();
        }
    }

    /// Exports all reading progress, favorites, tags, ratings, bookmarks, and portable
    /// preferences into a single validated JSON backup file (excluding machine-local paths).
    ///
    /// # Errors
    ///
    /// Returns an error if the destination is a symlink or if serialization/I/O fails.
    pub fn export_backup_to_path(&self, destination: &Path) -> Result<BackupSummary, String> {
        let _ = self.flush();
        if let Ok(meta) = fs::symlink_metadata(destination)
            && meta.file_type().is_symlink()
        {
            return Err("refusing to overwrite a symbolic link".to_string());
        }
        let exported_at_ms = now_epoch_ms();
        let (folders, preferences) = {
            let guard = self.state.read().expect("metadata lock poisoned");
            (
                guard.folders.clone(),
                sanitize_portable_preferences(&guard.preferences),
            )
        };
        let folder_count = folders.len();
        let bookmark_count: usize = folders.values().map(|f| f.bookmarks.len()).sum();

        let backup = MetadataBackupV1 {
            format: BACKUP_FORMAT_TAG.to_string(),
            version: BACKUP_SCHEMA_VERSION,
            exported_at_ms,
            folders,
            preferences,
        };
        let serialized = serde_json::to_string_pretty(&backup)
            .map_err(|e| format!("failed to serialize backup: {e}"))?;
        let tmp = destination.with_extension("shiori-backup.tmp");
        fs::write(&tmp, serialized)
            .map_err(|e| format!("failed to write temporary backup file: {e}"))?;
        if let Err(err) = fs::rename(&tmp, destination) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("failed to save backup file: {err}"));
        }

        Ok(BackupSummary {
            folder_count,
            bookmark_count,
            exported_at_ms,
        })
    }

    /// Validates and imports a Shiori metadata backup file, atomically replacing in-memory
    /// and on-disk metadata while preserving a rolling backup of the previous state.
    ///
    /// Invalid or tampered files are rejected before touching any existing data.
    ///
    /// # Errors
    ///
    /// Returns an error if the source is missing, a symlink, oversized, malformed, or
    /// fails schema validation.
    pub fn import_backup_from_path(&self, source: &Path) -> Result<BackupSummary, String> {
        let meta = fs::symlink_metadata(source)
            .map_err(|_| "selected backup file does not exist".to_string())?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("selected backup must be a regular file".to_string());
        }
        if meta.len() > MAX_BACKUP_FILE_BYTES {
            return Err("backup file exceeds maximum allowed size (32 MiB)".to_string());
        }
        let raw =
            fs::read_to_string(source).map_err(|e| format!("failed to read backup file: {e}"))?;
        let parsed: MetadataBackupV1 =
            serde_json::from_str(&raw).map_err(|e| format!("invalid backup JSON payload: {e}"))?;
        let validated = validate_backup_payload(parsed)?;

        let folder_count = validated.folders.len();
        let bookmark_count: usize = validated.folders.values().map(|f| f.bookmarks.len()).sum();
        let exported_at_ms = validated.exported_at_ms;

        {
            let mut guard = self.state.write().expect("metadata lock poisoned");
            // Preserve machine-local preferences (such as quickCopyDestination)
            let local_quick_copy = guard.preferences.get("quickCopyDestination").cloned();
            guard.folders = validated.folders;
            guard.preferences = validated.preferences;
            if let Some(qc) = local_quick_copy {
                guard
                    .preferences
                    .insert("quickCopyDestination".to_string(), qc);
            }
            guard.dirty = true;
        }
        self.flush()?;

        Ok(BackupSummary {
            folder_count,
            bookmark_count,
            exported_at_ms,
        })
    }

    /// Returns the number of rolling backup files currently retained in `<data_dir>/backups`.
    #[must_use]
    pub fn rolling_backups_count(&self) -> usize {
        let Some(data_dir) = self.file_path.parent() else {
            return 0;
        };
        list_rolling_backup_paths(data_dir).len()
    }
}

struct LoadOutcome {
    folders: HashMap<String, FolderMetadata>,
    preferences: HashMap<String, serde_json::Value>,
    needs_initial_save: bool,
    writes_blocked: bool,
    load_warning: Option<MetadataLoadWarning>,
}

fn list_rolling_backup_paths(data_dir: &Path) -> Vec<PathBuf> {
    let backups_dir = data_dir.join(BACKUPS_DIR_NAME);
    let mut entries: Vec<PathBuf> = fs::read_dir(&backups_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("metadata-") && n.ends_with(".json"))
        })
        .collect();
    entries.sort();
    entries
}

fn has_valid_rolling_backup(metadata_path: &Path) -> bool {
    let Some(data_dir) = metadata_path.parent() else {
        return false;
    };
    !list_rolling_backup_paths(data_dir).is_empty()
}

fn read_metadata_with_retries(metadata_path: &Path) -> Result<String, std::io::Error> {
    const RETRY_DELAYS_MS: &[u64] = &[80, 160, 320];
    let mut last_err = None;
    for attempt in 0..=RETRY_DELAYS_MS.len() {
        match fs::read_to_string(metadata_path) {
            Ok(raw) => return Ok(raw),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Err(err),
            Err(err) => {
                last_err = Some(err);
                if let Some(&delay_ms) = RETRY_DELAYS_MS.get(attempt) {
                    std::thread::sleep(Duration::from_millis(delay_ms));
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("failed to read metadata.json")))
}

fn load_or_migrate(metadata_path: &Path, legacy_progress_path: &Path) -> LoadOutcome {
    match read_metadata_with_retries(metadata_path) {
        Ok(raw) => match serde_json::from_str::<serde_json::Value>(&raw) {
            Ok(val) => {
                let version = val
                    .get("version")
                    .and_then(serde_json::Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok());
                match version {
                    Some(METADATA_SCHEMA_VERSION) => {
                        if let Ok(parsed) = serde_json::from_value::<PersistedMetadataV2>(val) {
                            return LoadOutcome {
                                folders: parsed.folders,
                                preferences: parsed.preferences,
                                needs_initial_save: false,
                                writes_blocked: false,
                                load_warning: None,
                            };
                        }
                    }
                    Some(1) => {
                        if let Ok(mut parsed) = serde_json::from_value::<PersistedMetadataV2>(val) {
                            // Migration v1 -> v2: normalize tags & clamp ratings
                            for record in parsed.folders.values_mut() {
                                record.tags.sort();
                                record.tags.dedup();
                                if let Some(r) = record.rating
                                    && !(1..=5).contains(&r)
                                {
                                    record.rating = None;
                                }
                            }
                            return LoadOutcome {
                                folders: parsed.folders,
                                preferences: parsed.preferences,
                                needs_initial_save: true,
                                writes_blocked: false,
                                load_warning: None,
                            };
                        }
                    }
                    Some(v) if v > METADATA_SCHEMA_VERSION => {
                        // Never touch or overwrite a file produced by a newer version of Shiori (SHI-85)
                        let has_backup = has_valid_rolling_backup(metadata_path);
                        return LoadOutcome {
                            folders: HashMap::new(),
                            preferences: HashMap::new(),
                            needs_initial_save: false,
                            writes_blocked: true,
                            load_warning: Some(MetadataLoadWarning {
                                kind: "newer_version".to_string(),
                                message: format!(
                                    "metadata.json provient d'une version plus récente de Shiori (schéma v{v} > v{METADATA_SCHEMA_VERSION}). L'écriture est désactivée pour protéger vos données."
                                ),
                                has_backup,
                                writes_blocked: true,
                            }),
                        };
                    }
                    _ => {}
                }

                // Invalid schema or unrecognized version (< current)
                handle_corrupt_metadata_file(
                    metadata_path,
                    "metadata.json contient une structure invalide ou corrompue",
                )
            }
            Err(_) => handle_corrupt_metadata_file(
                metadata_path,
                "metadata.json est corrompu (JSON illisible)",
            ),
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            // Migration v0 -> v2: import legacy `reading-progress.json` from SHI-5 if present
            if let Ok(raw) = fs::read_to_string(legacy_progress_path)
                && let Ok(legacy) = serde_json::from_str::<LegacyProgressFileV1>(&raw)
                && legacy.version == 1
            {
                let mut folders = HashMap::with_capacity(legacy.entries.len());
                for (folder_id, prog) in legacy.entries {
                    let updated_at = prog.updated_at_ms;
                    folders.insert(
                        folder_id.clone(),
                        FolderMetadata {
                            folder_id,
                            fingerprint: None,
                            progress: Some(prog),
                            favorite: false,
                            tags: Vec::new(),
                            rating: None,
                            bookmarks: Vec::new(),
                            custom_cover_image_id: None,
                            custom_cover_image_name: None,
                            reading_preferences: None,
                            updated_at_ms: updated_at,
                        },
                    );
                }
                return LoadOutcome {
                    folders,
                    preferences: HashMap::new(),
                    needs_initial_save: true,
                    writes_blocked: false,
                    load_warning: None,
                };
            }

            LoadOutcome {
                folders: HashMap::new(),
                preferences: HashMap::new(),
                needs_initial_save: false,
                writes_blocked: false,
                load_warning: None,
            }
        }
        Err(err) => {
            // I/O error (locked by antivirus/sync, permissions, etc.): never rename or overwrite (SHI-85)
            let has_backup = has_valid_rolling_backup(metadata_path);
            LoadOutcome {
                folders: HashMap::new(),
                preferences: HashMap::new(),
                needs_initial_save: false,
                writes_blocked: true,
                load_warning: Some(MetadataLoadWarning {
                    kind: "io_error".to_string(),
                    message: format!(
                        "Impossible de lire metadata.json ({err}). Vos données sont protégées (écriture désactivée)."
                    ),
                    has_backup,
                    writes_blocked: true,
                }),
            }
        }
    }
}

fn handle_corrupt_metadata_file(metadata_path: &Path, reason: &str) -> LoadOutcome {
    let has_backup = has_valid_rolling_backup(metadata_path);
    match backup_corrupt_file(metadata_path) {
        Ok(quarantine_path) => {
            let quarantine_name = quarantine_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("metadata.json.corrupt.bak");
            let writes_blocked = has_backup;
            let message = if has_backup {
                format!(
                    "{reason}. Le fichier a été mis de côté ({quarantine_name}). Vous pouvez restaurer la dernière sauvegarde automatique."
                )
            } else {
                format!(
                    "{reason}. Le fichier a été mis de côté ({quarantine_name}) et Shiori a démarré avec un état vide."
                )
            };
            LoadOutcome {
                folders: HashMap::new(),
                preferences: HashMap::new(),
                needs_initial_save: false,
                writes_blocked,
                load_warning: Some(MetadataLoadWarning {
                    kind: "corrupt".to_string(),
                    message,
                    has_backup,
                    writes_blocked,
                }),
            }
        }
        Err(err) => {
            // Quarantine rename failed: refuse all writes so the original file is never overwritten (SHI-85)
            LoadOutcome {
                folders: HashMap::new(),
                preferences: HashMap::new(),
                needs_initial_save: false,
                writes_blocked: true,
                load_warning: Some(MetadataLoadWarning {
                    kind: "io_error".to_string(),
                    message: format!(
                        "{reason}, et impossible de le mettre de côté ({err}). L'écriture est désactivée pour ne rien écraser."
                    ),
                    has_backup,
                    writes_blocked: true,
                }),
            }
        }
    }
}

fn backup_corrupt_file(path: &Path) -> Result<PathBuf, std::io::Error> {
    let ts = now_epoch_ms();
    let backup = path.with_extension(format!("json.corrupt.{ts}.bak"));
    fs::rename(path, &backup)?;
    Ok(backup)
}

fn is_non_empty_valid_metadata_file(path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(parsed) = serde_json::from_str::<PersistedMetadataV2>(&raw) else {
        return false;
    };
    !parsed.folders.is_empty() || !parsed.preferences.is_empty()
}

fn rotate_rolling_backup(metadata_path: &Path, session_backup_done: Option<&AtomicBool>) {
    if !metadata_path.exists() {
        return;
    }
    if let Some(flag) = session_backup_done
        && flag.load(Ordering::Acquire)
    {
        return;
    }
    if !is_non_empty_valid_metadata_file(metadata_path) {
        return;
    }
    let Some(data_dir) = metadata_path.parent() else {
        return;
    };
    let backups_dir = data_dir.join(BACKUPS_DIR_NAME);
    if fs::create_dir_all(&backups_dir).is_err() {
        return;
    }
    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let stamp = now_epoch_ms();
    let backup_path = backups_dir.join(format!("metadata-{stamp:016}-{seq:06}.json"));
    if fs::copy(metadata_path, &backup_path).is_err() {
        return;
    }
    if let Some(flag) = session_backup_done {
        flag.store(true, Ordering::Release);
    }

    let mut entries = list_rolling_backup_paths(data_dir);
    while entries.len() > MAX_ROLLING_BACKUPS {
        if let Some(oldest) = entries.first().cloned() {
            let _ = fs::remove_file(oldest);
            entries.remove(0);
        }
    }
}

fn is_safe_identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn sanitize_portable_preferences(
    prefs: &HashMap<String, serde_json::Value>,
) -> HashMap<String, serde_json::Value> {
    prefs
        .iter()
        .filter(|(k, _)| k.as_str() != "quickCopyDestination")
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn validate_backup_payload(mut backup: MetadataBackupV1) -> Result<MetadataBackupV1, String> {
    if backup.format != BACKUP_FORMAT_TAG {
        return Err("invalid backup file format".to_string());
    }
    if backup.version != BACKUP_SCHEMA_VERSION {
        return Err(format!("unsupported backup version {}", backup.version));
    }
    for (folder_id, meta) in &mut backup.folders {
        if !is_safe_identifier(folder_id) || !is_safe_identifier(&meta.folder_id) {
            return Err("backup contains an invalid folder identifier".to_string());
        }
        if meta.folder_id != *folder_id {
            return Err("backup folder identifier mismatch".to_string());
        }
        if let Some(rating) = meta.rating
            && !(1..=5).contains(&rating)
        {
            return Err("backup contains an out-of-range rating".to_string());
        }
        meta.tags = meta
            .tags
            .iter()
            .map(|t| t.trim().chars().take(48).collect::<String>())
            .filter(|t| !t.is_empty())
            .collect();
        meta.tags.sort();
        meta.tags.dedup();

        for bm in &mut meta.bookmarks {
            if !is_safe_identifier(&bm.folder_id) || !is_safe_identifier(&bm.image_id) {
                return Err("backup contains an invalid bookmark identifier".to_string());
            }
            if let Some(ref mut note) = bm.note {
                *note = note.trim().chars().take(500).collect();
            }
        }
    }
    backup.preferences = sanitize_portable_preferences(&backup.preferences);
    Ok(backup)
}

fn save_metadata_atomic(
    path: &Path,
    payload: &PersistedMetadataV2,
    session_backup_done: Option<&AtomicBool>,
) -> Result<(), String> {
    let serialized =
        serde_json::to_string(payload).map_err(|e| format!("failed to serialize metadata: {e}"))?;
    let seq = METADATA_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
    fs::write(&tmp, serialized).map_err(|e| format!("failed to write temporary metadata: {e}"))?;
    if session_backup_done.is_some() {
        rotate_rolling_backup(path, session_backup_done);
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("failed to commit metadata: {err}"));
    }
    Ok(())
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn migrates_legacy_reading_progress_and_v1_schema_to_v2() {
        let dir = tempdir().expect("tempdir");
        let legacy = serde_json::json!({
            "version": 1,
            "entries": {
                "fld_legacy_1": {
                    "folderId": "fld_legacy_1",
                    "lastPageIndex": 7,
                    "totalPages": 24,
                    "completed": false,
                    "updatedAtMs": 1_760_000_000_000u64
                }
            }
        });
        fs::write(
            dir.path().join(LEGACY_PROGRESS_FILE_NAME),
            serde_json::to_string(&legacy).expect("json"),
        )
        .expect("write legacy");

        let store = MetadataStore::new(dir.path()).expect("migrate v0->v2");
        let progress = store.list_reading_progress();
        assert_eq!(
            progress.get("fld_legacy_1").map(|p| p.last_page_index),
            Some(7)
        );
        assert!(dir.path().join(METADATA_FILE_NAME).exists());

        // Test v1 -> v2 migration with duplicate tags & invalid rating
        let v1_dir = tempdir().expect("v1 dir");
        let v1 = serde_json::json!({
            "version": 1,
            "folders": {
                "fld_a": {
                    "folderId": "fld_a",
                    "favorite": true,
                    "tags": ["shonen", "action", "shonen"],
                    "rating": 99,
                    "updatedAtMs": 100
                }
            }
        });
        fs::write(
            v1_dir.path().join(METADATA_FILE_NAME),
            serde_json::to_string(&v1).expect("json"),
        )
        .expect("write v1");

        let migrated = MetadataStore::new(v1_dir.path()).expect("migrate v1->v2");
        let meta = migrated.get_folder_metadata("fld_a").expect("fld_a");
        assert!(meta.favorite);
        assert_eq!(meta.tags, vec!["action", "shonen"]);
        assert_eq!(meta.rating, None);
    }

    #[test]
    fn reconciles_metadata_after_folder_rename_or_move_via_content_fingerprint() {
        let dir = tempdir().expect("tempdir");
        let store =
            MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("init");

        let fp = compute_folder_fingerprint(&[
            ImageFingerprintPart {
                name: "01.png",
                size_bytes: 512_000,
                modified_ms: 1_760_000_000_000,
            },
            ImageFingerprintPart {
                name: "02.png",
                size_bytes: 610_000,
                modified_ms: 1_760_000_001_000,
            },
        ])
        .expect("fingerprint");

        // Record progress, favorite, tags & rating under original folder_id
        store.update_progress("fld_old", 5, 20).expect("progress");
        store.set_favorite("fld_old", true).expect("favorite");
        store
            .set_tags("fld_old", vec!["seinen".to_string(), "favori".to_string()])
            .expect("tags");
        store.set_rating("fld_old", Some(5)).expect("rating");

        // Initial scan binds fingerprint to fld_old
        let active_initial: HashSet<String> = ["fld_old".to_string()].into_iter().collect();
        let migrated_0 = store.reconcile_folders(
            &[ScannedFolderFingerprint {
                folder_id: "fld_old".to_string(),
                fingerprint: Some(fp.clone()),
                folder_name: "Old Folder".to_string(),
                images: Vec::new(),
            }],
            &active_initial,
        );
        assert_eq!(migrated_0, 0);

        // User renames folder -> new folder_id `fld_renamed` with same image fingerprint
        let active_after_rename: HashSet<String> =
            ["fld_renamed".to_string()].into_iter().collect();
        let migrated_1 = store.reconcile_folders(
            &[ScannedFolderFingerprint {
                folder_id: "fld_renamed".to_string(),
                fingerprint: Some(fp),
                folder_name: "Renamed Folder".to_string(),
                images: Vec::new(),
            }],
            &active_after_rename,
        );
        assert_eq!(migrated_1, 1);

        assert!(store.get_folder_metadata("fld_old").is_none());
        let recovered = store
            .get_folder_metadata("fld_renamed")
            .expect("recovered metadata");
        assert!(recovered.favorite);
        assert_eq!(recovered.rating, Some(5));
        assert_eq!(recovered.tags, vec!["favori", "seinen"]);
        assert_eq!(
            recovered.progress.as_ref().map(|p| p.last_page_index),
            Some(5)
        );
        assert_eq!(
            recovered.progress.as_ref().map(|p| p.folder_id.as_str()),
            Some("fld_renamed")
        );
    }

    #[test]
    fn backs_up_corrupted_metadata_file_and_restarts_cleanly() {
        let dir = tempdir().expect("tempdir");
        let meta_path = dir.path().join(METADATA_FILE_NAME);
        fs::write(&meta_path, b"{not valid json!!!").expect("write corrupt");

        let store = MetadataStore::new(dir.path()).expect("survives corruption");
        assert!(store.list_all_metadata().is_empty());
        assert!(!meta_path.exists());

        // Verify backup file was created alongside
        let backups: Vec<_> = fs::read_dir(dir.path())
            .expect("read_dir")
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_str()
                    .is_some_and(|n| n.starts_with("metadata.json.corrupt."))
            })
            .collect();
        assert_eq!(backups.len(), 1);
    }

    #[test]
    fn persists_favorites_and_preserves_across_relocation() {
        let dir = tempdir().expect("tempdir");
        let store = MetadataStore::new(dir.path()).expect("init store");
        assert!(store.list_favorite_folder_ids().is_empty());

        store.set_favorite("fld_alpha", true).expect("fav alpha");
        store.set_favorite("fld_beta", true).expect("fav beta");
        assert_eq!(
            store.list_favorite_folder_ids(),
            vec!["fld_alpha".to_string(), "fld_beta".to_string()]
        );

        // Relocating a folder preserves its favorite state
        store.relocate_folder_id("fld_alpha", "fld_alpha_moved");
        store.set_favorite("fld_beta", false).expect("unfav beta");

        let reloaded = MetadataStore::new(dir.path()).expect("reload store");
        assert_eq!(
            reloaded.list_favorite_folder_ids(),
            vec!["fld_alpha_moved".to_string()]
        );
    }

    #[test]
    fn persists_bookmarks_with_notes_and_relocates_on_folder_rename() {
        let dir = tempdir().expect("tempdir");
        let store = MetadataStore::new(dir.path()).expect("init store");
        assert!(store.list_bookmarks().is_empty());

        let saved = store
            .upsert_bookmark(PageBookmark {
                folder_id: "fld_ch1".to_string(),
                page_index: 4,
                image_id: "img_005".to_string(),
                folder_name: "Chapitre 1".to_string(),
                library_id: "lib_1".to_string(),
                note: Some("  Scène d'ouverture  ".to_string()),
                created_at_ms: 1000,
            })
            .expect("upsert bookmark 1");
        assert_eq!(saved.note.as_deref(), Some("Scène d'ouverture"));

        store
            .upsert_bookmark(PageBookmark {
                folder_id: "fld_ch1".to_string(),
                page_index: 12,
                image_id: "img_013".to_string(),
                folder_name: "Chapitre 1".to_string(),
                library_id: "lib_1".to_string(),
                note: None,
                created_at_ms: 2000,
            })
            .expect("upsert bookmark 2");

        // Updating an existing page bookmark replaces its note while keeping created_at_ms
        let updated = store
            .upsert_bookmark(PageBookmark {
                folder_id: "fld_ch1".to_string(),
                page_index: 4,
                image_id: "img_005".to_string(),
                folder_name: "Chapitre 1".to_string(),
                library_id: "lib_1".to_string(),
                note: Some("Planche préférée".to_string()),
                created_at_ms: 0,
            })
            .expect("update bookmark note");
        assert_eq!(updated.created_at_ms, 1000);
        assert_eq!(updated.note.as_deref(), Some("Planche préférée"));

        // Relocating the folder preserves bookmarks and updates their folder_id
        store.relocate_folder_id("fld_ch1", "fld_ch1_renamed");

        let reloaded = MetadataStore::new(dir.path()).expect("reload store");
        let list = reloaded.list_bookmarks();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].page_index, 12);
        assert_eq!(list[0].folder_id, "fld_ch1_renamed");
        assert_eq!(list[1].page_index, 4);
        assert_eq!(list[1].folder_id, "fld_ch1_renamed");
        assert_eq!(list[1].note.as_deref(), Some("Planche préférée"));

        assert!(
            reloaded
                .remove_bookmark("fld_ch1_renamed", 12)
                .expect("remove bookmark")
        );
        assert!(
            !reloaded
                .remove_bookmark("fld_ch1_renamed", 99)
                .expect("remove missing")
        );
        assert_eq!(reloaded.list_bookmarks().len(), 1);
    }

    #[test]
    fn persists_tags_ratings_and_tag_colors() {
        let dir = tempdir().expect("tempdir");
        let store = MetadataStore::new(dir.path()).expect("init store");

        let meta = store
            .set_tags(
                "fld_seinen",
                vec![
                    "  Seinen ".to_string(),
                    "Action".to_string(),
                    "Seinen".to_string(),
                    String::new(),
                ],
            )
            .expect("set tags");
        assert_eq!(meta.tags, vec!["Action", "Seinen"]);

        let rated = store.set_rating("fld_seinen", Some(4)).expect("set rating");
        assert_eq!(rated.rating, Some(4));
        assert!(store.set_rating("fld_seinen", Some(6)).is_err());

        store
            .set_preference("tagColors", serde_json::json!({ "Seinen": "amber" }))
            .expect("set tag colors");

        let reloaded = MetadataStore::new(dir.path()).expect("reload store");
        let loaded_meta = reloaded
            .get_folder_metadata("fld_seinen")
            .expect("loaded meta");
        assert_eq!(loaded_meta.tags, vec!["Action", "Seinen"]);
        assert_eq!(loaded_meta.rating, Some(4));
        assert_eq!(
            reloaded.get_preference("tagColors"),
            Some(serde_json::json!({ "Seinen": "amber" }))
        );
    }

    #[test]
    fn coalesces_twenty_rapid_page_turns_into_at_most_two_disk_writes() {
        let dir = tempdir().expect("tempdir");
        let store = MetadataStore::with_coalesce_interval(dir.path(), Duration::from_millis(120))
            .expect("init store");

        // Simulate turning 20 pages in a row (every 15 ms -> 300 ms total)
        for page in 0..20usize {
            store
                .update_progress("fld_chapter_1", page, 40)
                .expect("update progress");
            std::thread::sleep(Duration::from_millis(15));
        }

        // Wait for the trailing-edge debounce to flush once
        std::thread::sleep(Duration::from_millis(250));
        let writes = store.flush_count();
        assert!(
            (1..=2).contains(&writes),
            "expected 1 or 2 coalesced disk writes for 20 page turns, got {writes}"
        );

        let reloaded = MetadataStore::new(dir.path()).expect("reload");
        assert_eq!(
            reloaded
                .get_folder_metadata("fld_chapter_1")
                .and_then(|m| m.progress)
                .map(|p| p.last_page_index),
            Some(19)
        );
    }

    #[test]
    fn exports_clears_and_restores_progress_tags_ratings_and_bookmarks() {
        let dir = tempdir().expect("tempdir");
        let backup_file = dir.path().join("export-test.json");
        let store = MetadataStore::new(dir.path()).expect("init store");

        store
            .update_progress("fld_berserk_01", 14, 30)
            .expect("progress");
        store.set_favorite("fld_berserk_01", true).expect("fav");
        store
            .set_tags(
                "fld_berserk_01",
                vec!["Seinen".to_string(), "Dark".to_string()],
            )
            .expect("tags");
        store.set_rating("fld_berserk_01", Some(5)).expect("rating");
        store
            .upsert_bookmark(PageBookmark {
                folder_id: "fld_berserk_01".to_string(),
                page_index: 12,
                image_id: "img_0012".to_string(),
                folder_name: "Tome 01".to_string(),
                library_id: "lib_1".to_string(),
                note: Some("Double page incroyable".to_string()),
                created_at_ms: 1_700_000_000_000,
            })
            .expect("bookmark");
        store
            .set_preference("tagColors", serde_json::json!({ "Seinen": "rose" }))
            .expect("tagColors");
        // Machine-local path preference must NOT be exported
        store
            .set_preference(
                "quickCopyDestination",
                serde_json::json!("C:\\Secret\\Dest"),
            )
            .expect("quickCopy");

        let exported = store
            .export_backup_to_path(&backup_file)
            .expect("export backup");
        assert_eq!(exported.folder_count, 1);
        assert_eq!(exported.bookmark_count, 1);
        let raw_export = fs::read_to_string(&backup_file).expect("read export");
        assert!(!raw_export.contains("quickCopyDestination"));
        assert!(!raw_export.contains("Secret"));

        // Fresh empty installation
        let fresh_dir = tempdir().expect("fresh dir");
        let fresh_store = MetadataStore::new(fresh_dir.path()).expect("fresh store");
        assert!(fresh_store.get_folder_metadata("fld_berserk_01").is_none());

        let imported = fresh_store
            .import_backup_from_path(&backup_file)
            .expect("import backup");
        assert_eq!(imported.folder_count, 1);
        assert_eq!(imported.bookmark_count, 1);

        let restored = fresh_store
            .get_folder_metadata("fld_berserk_01")
            .expect("restored meta");
        assert_eq!(
            restored.progress.as_ref().map(|p| p.last_page_index),
            Some(14)
        );
        assert!(restored.favorite);
        assert_eq!(restored.tags, vec!["Dark", "Seinen"]);
        assert_eq!(restored.rating, Some(5));
        assert_eq!(restored.bookmarks.len(), 1);
        assert_eq!(
            restored.bookmarks[0].note.as_deref(),
            Some("Double page incroyable")
        );
        assert_eq!(
            fresh_store.get_preference("tagColors"),
            Some(serde_json::json!({ "Seinen": "rose" }))
        );
    }

    #[test]
    fn rejects_invalid_backup_without_touching_existing_data() {
        let dir = tempdir().expect("tempdir");
        let store = MetadataStore::new(dir.path()).expect("init store");
        store.set_favorite("fld_keep", true).expect("set fav");

        let bad_json = dir.path().join("bad.json");
        fs::write(&bad_json, "{not valid json").expect("write bad");
        assert!(store.import_backup_from_path(&bad_json).is_err());

        let wrong_format = dir.path().join("wrong_fmt.json");
        fs::write(
            &wrong_format,
            r#"{"format":"other","version":1,"exportedAtMs":0,"folders":{}}"#,
        )
        .expect("write wrong fmt");
        assert!(store.import_backup_from_path(&wrong_format).is_err());

        let traversal_id = dir.path().join("traversal.json");
        fs::write(
            &traversal_id,
            r#"{"format":"shiori-metadata-backup","version":1,"exportedAtMs":0,"folders":{"../escape":{"folderId":"../escape","favorite":true}}}"#,
        )
        .expect("write traversal");
        assert!(store.import_backup_from_path(&traversal_id).is_err());

        // Existing data must remain untouched
        assert!(
            store
                .get_folder_metadata("fld_keep")
                .is_some_and(|m| m.favorite)
        );
    }

    #[test]
    fn maintains_at_most_five_rolling_backups() {
        let dir = tempdir().expect("tempdir");

        // Within a single session, multiple writes trigger at most ONE rolling backup (SHI-85)
        {
            let store = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO)
                .expect("init store");
            for i in 0..8usize {
                store
                    .set_rating(&format!("fld_{i}"), Some(((i % 5) + 1) as u8))
                    .expect("set rating");
            }
            assert_eq!(store.rolling_backups_count(), 1);
        }

        // Across 8 distinct sessions, rolling backups are capped at MAX_ROLLING_BACKUPS (5)
        for session in 0..8usize {
            let store = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO)
                .expect("reopen store");
            store
                .set_rating(&format!("fld_s_{session}"), Some(5))
                .expect("set rating");
            assert!(store.rolling_backups_count() <= MAX_ROLLING_BACKUPS);
        }

        let final_store =
            MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("final");
        assert_eq!(final_store.rolling_backups_count(), MAX_ROLLING_BACKUPS);
    }

    #[test]
    fn newer_schema_version_is_refused_without_modifying_file_and_blocks_writes() {
        let dir = tempdir().expect("tempdir");
        let meta_path = dir.path().join(METADATA_FILE_NAME);
        let future_json =
            r#"{"version":99,"folders":{"fld_future":{"folderId":"fld_future","favorite":true}}}"#;
        fs::write(&meta_path, future_json).expect("write future schema");

        let store = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO)
            .expect("open future schema");
        let warning = store
            .load_warning()
            .expect("expected newer_version warning");
        assert_eq!(warning.kind, "newer_version");
        assert!(warning.writes_blocked);
        assert!(store.writes_blocked());

        // Attempting to write must fail and leave the original file untouched
        assert!(store.set_favorite("fld_new", true).is_err());
        assert_eq!(
            fs::read_to_string(&meta_path).expect("read original"),
            future_json
        );
    }

    #[test]
    fn io_error_on_metadata_file_never_overwrites_and_sets_warning() {
        let dir = tempdir().expect("tempdir");
        let meta_path = dir.path().join(METADATA_FILE_NAME);
        // Creating a directory at metadata.json triggers a deterministic non-NotFound I/O error
        fs::create_dir(&meta_path).expect("create dir at metadata.json");

        let store = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO)
            .expect("open with io error");
        let warning = store.load_warning().expect("expected io_error warning");
        assert_eq!(warning.kind, "io_error");
        assert!(warning.writes_blocked);
        assert!(meta_path.is_dir(), "must never rename/remove on I/O error");
        assert!(store.set_favorite("fld_new", true).is_err());
    }

    #[test]
    fn corrupt_file_with_existing_rolling_backup_warns_blocks_writes_and_restores_cleanly() {
        let dir = tempdir().expect("tempdir");
        let meta_path = dir.path().join(METADATA_FILE_NAME);

        // Session 1 & 2: populate valid data and create a rolling backup
        {
            let s1 = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("s1");
            s1.set_favorite("fld_precious", true).expect("fav");
        }
        {
            let s2 = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("s2");
            s2.set_rating("fld_precious", Some(5)).expect("rating");
            assert_eq!(s2.rolling_backups_count(), 1);
        }

        // Corrupt metadata.json
        fs::write(&meta_path, b"{corrupted json!!!").expect("corrupt");

        // Session 3: detects corruption, quarantines it, blocks writes because a backup exists
        let s3 = MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("s3");
        let warning = s3.load_warning().expect("expected corrupt warning");
        assert_eq!(warning.kind, "corrupt");
        assert!(warning.has_backup);
        assert!(warning.writes_blocked);
        assert!(s3.set_favorite("fld_other", true).is_err());

        // Restore latest rolling backup -> data recovered, writes unblocked, warning cleared
        let summary = s3
            .restore_latest_rolling_backup()
            .expect("restore latest backup");
        assert_eq!(summary.folder_count, 1);
        assert!(s3.load_warning().is_none());
        assert!(!s3.writes_blocked());
        assert!(
            s3.get_folder_metadata("fld_precious")
                .is_some_and(|m| m.favorite)
        );
    }

    #[test]
    fn attaches_fingerprint_on_create_and_merges_orphan_into_existing_record() {
        let dir = tempdir().expect("tempdir");
        let store =
            MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("init");

        // Initial scan registers fingerprint for fld_old (before any user metadata exists)
        let fp = Some("fp_chapter_unique_123456".to_string());
        let active1: HashSet<String> = ["fld_old".to_string()].into_iter().collect();
        store.reconcile_folders(
            &[ScannedFolderFingerprint {
                folder_id: "fld_old".to_string(),
                fingerprint: fp.clone(),
                folder_name: "Old".to_string(),
                images: Vec::new(),
            }],
            &active1,
        );

        // First read creates the record -> fingerprint must be attached immediately (no extra scan)
        store.update_progress("fld_old", 12, 24).expect("progress");
        store.set_favorite("fld_old", true).expect("fav");
        store
            .set_tags("fld_old", vec!["Action".to_string()])
            .expect("tags");
        let created = store.get_folder_metadata("fld_old").expect("created");
        assert_eq!(created.fingerprint, fp);

        // Simulate a fresh partial record already existing on the new folder_id before reconciliation
        store.set_rating("fld_new", Some(5)).expect("new rating");

        // Reconcile after rename/move -> orphan fld_old must merge into fld_new (preserving both!)
        let active2: HashSet<String> = ["fld_new".to_string()].into_iter().collect();
        let migrated = store.reconcile_folders(
            &[ScannedFolderFingerprint {
                folder_id: "fld_new".to_string(),
                fingerprint: fp,
                folder_name: "New".to_string(),
                images: Vec::new(),
            }],
            &active2,
        );
        assert_eq!(migrated, 1);
        assert!(store.get_folder_metadata("fld_old").is_none());

        let merged = store.get_folder_metadata("fld_new").expect("merged");
        assert_eq!(
            merged.progress.as_ref().map(|p| p.last_page_index),
            Some(12)
        );
        assert_eq!(
            merged.progress.as_ref().map(|p| p.folder_id.as_str()),
            Some("fld_new")
        );
        assert!(merged.favorite);
        assert_eq!(merged.tags, vec!["Action".to_string()]);
        assert_eq!(merged.rating, Some(5));
    }

    #[test]
    fn concurrent_flushes_never_truncate_or_regress_metadata_file() {
        let dir = tempdir().expect("tempdir");
        let store = Arc::new(
            MetadataStore::with_coalesce_interval(dir.path(), Duration::from_millis(5))
                .expect("init store"),
        );

        let mut handles = Vec::new();
        for t in 0..4usize {
            let s = Arc::clone(&store);
            handles.push(std::thread::spawn(move || {
                for i in 0..15usize {
                    let fid = format!("fld_t{t}_{i}");
                    s.update_progress(&fid, i, 20).expect("progress");
                    if i % 3 == 0 {
                        s.set_favorite(&fid, true).expect("fav");
                    }
                    let _ = s.flush();
                }
            }));
        }
        for h in handles {
            h.join().expect("thread join");
        }
        store.flush().expect("final flush");

        // Reload from disk and verify JSON is intact and contains every single record
        let reloaded = MetadataStore::new(dir.path()).expect("reload");
        assert!(reloaded.load_warning().is_none());
        for t in 0..4usize {
            for i in 0..15usize {
                let fid = format!("fld_t{t}_{i}");
                let rec = reloaded
                    .get_folder_metadata(&fid)
                    .expect("folder must exist on disk");
                assert_eq!(rec.progress.as_ref().map(|p| p.last_page_index), Some(i));
            }
        }
    }

    #[test]
    fn reopening_completed_folder_never_clears_completed_status() {
        let dir = tempdir().expect("tempdir");
        let store =
            MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("init store");

        // Mark folder as read (completed = true)
        let marked = store
            .set_read_status("fld_done", 20, true)
            .expect("mark read")
            .expect("progress");
        assert!(marked.completed);

        // Reopen at page 0 and browse to page 3 -> completed MUST stay true
        let p0 = store.update_progress("fld_done", 0, 20).expect("page 0");
        assert!(p0.completed);
        let p3 = store.update_progress("fld_done", 3, 20).expect("page 3");
        assert!(p3.completed);
        assert_eq!(p3.last_page_index, 3);

        // Only explicit mark-unread clears completed status
        let cleared = store
            .set_read_status("fld_done", 20, false)
            .expect("mark unread");
        assert!(cleared.is_none());
    }

    #[test]
    fn reconcile_migrates_custom_cover_and_bookmark_image_ids_on_rename() {
        let dir = tempdir().expect("tempdir");
        let store =
            MetadataStore::with_coalesce_interval(dir.path(), Duration::ZERO).expect("init store");

        let fp = Some("fp_rename_cover_bm_123456".to_string());
        let old_images = vec![
            ("img_old_1".to_string(), "01.png".to_string()),
            ("img_old_2".to_string(), "02.png".to_string()),
            ("img_old_3".to_string(), "03.png".to_string()),
        ];
        let active1: HashSet<String> = ["fld_old".to_string()].into_iter().collect();
        store.reconcile_folders(
            &[ScannedFolderFingerprint {
                folder_id: "fld_old".to_string(),
                fingerprint: fp.clone(),
                folder_name: "Chapitre 1".to_string(),
                images: old_images,
            }],
            &active1,
        );

        // User sets custom cover to 03.png and bookmarks page 1 (02.png)
        store
            .set_custom_cover("fld_old", Some("img_old_3".to_string()))
            .expect("custom cover");
        store
            .upsert_bookmark(PageBookmark {
                library_id: "lib_1".to_string(),
                folder_id: "fld_old".to_string(),
                folder_name: "Chapitre 1".to_string(),
                page_index: 1,
                image_id: "img_old_2".to_string(),
                note: Some("Scene cle".to_string()),
                created_at_ms: 0,
            })
            .expect("bookmark");

        // Folder is renamed -> new folder_id + new image_ids for same filenames
        let new_images = vec![
            ("img_new_1".to_string(), "01.png".to_string()),
            ("img_new_2".to_string(), "02.png".to_string()),
            ("img_new_3".to_string(), "03.png".to_string()),
        ];
        let active2: HashSet<String> = ["fld_new".to_string()].into_iter().collect();
        let migrated = store.reconcile_folders(
            &[ScannedFolderFingerprint {
                folder_id: "fld_new".to_string(),
                fingerprint: fp,
                folder_name: "Chapitre 1 Renomme".to_string(),
                images: new_images,
            }],
            &active2,
        );
        assert_eq!(migrated, 1);

        let meta = store.get_folder_metadata("fld_new").expect("migrated meta");
        assert_eq!(meta.custom_cover_image_id.as_deref(), Some("img_new_3"));
        assert_eq!(meta.custom_cover_image_name.as_deref(), Some("03.png"));
        assert_eq!(meta.bookmarks.len(), 1);
        assert_eq!(meta.bookmarks[0].folder_id, "fld_new");
        assert_eq!(meta.bookmarks[0].folder_name, "Chapitre 1 Renomme");
        assert_eq!(meta.bookmarks[0].image_id, "img_new_2");
    }

    #[test]
    fn persists_validates_and_backs_up_series_reading_preferences() {
        let dir = tempdir().expect("tempdir");
        let store = MetadataStore::new(dir.path()).expect("init store");

        let webtoon_prefs = SeriesReadingPreferences {
            reading_mode: "webtoon".to_string(),
            reading_direction: "ltr".to_string(),
            fit_mode: "width".to_string(),
            isolate_cover: false,
            scaling_filter: "pixelated".to_string(),
        };
        let saved = store
            .set_reading_preferences("fld_series_webtoon", Some(webtoon_prefs.clone()))
            .expect("save prefs");
        assert_eq!(saved.reading_preferences, Some(webtoon_prefs.clone()));

        // Invalid values are rejected
        assert!(
            store
                .set_reading_preferences(
                    "fld_series_webtoon",
                    Some(SeriesReadingPreferences {
                        reading_mode: "invalid".to_string(),
                        reading_direction: "rtl".to_string(),
                        fit_mode: "contain".to_string(),
                        isolate_cover: true,
                        scaling_filter: "smooth".to_string(),
                    }),
                )
                .is_err()
        );
        assert!(
            store
                .set_reading_preferences(
                    "fld_series_webtoon",
                    Some(SeriesReadingPreferences {
                        reading_mode: "single".to_string(),
                        reading_direction: "rtl".to_string(),
                        fit_mode: "contain".to_string(),
                        isolate_cover: true,
                        scaling_filter: "blurry".to_string(),
                    }),
                )
                .is_err()
        );
        // Legacy JSON without scalingFilter defaults to "smooth"
        let legacy: SeriesReadingPreferences = serde_json::from_str(
            r#"{"readingMode":"single","readingDirection":"rtl","fitMode":"contain","isolateCover":true}"#,
        )
        .expect("deserialize legacy prefs");
        assert_eq!(legacy.scaling_filter, "smooth");
        assert!(store.set_reading_preferences("", None).is_err());

        // Reload from disk (simulates app restart)
        let reloaded = MetadataStore::new(dir.path()).expect("reload store");
        let meta = reloaded
            .get_folder_metadata("fld_series_webtoon")
            .expect("persisted series prefs");
        assert_eq!(meta.reading_preferences, Some(webtoon_prefs.clone()));

        // Export & import backup preserves reading_preferences
        let backup_path = dir.path().join("backup.json");
        reloaded
            .export_backup_to_path(&backup_path)
            .expect("export backup");
        let other_dir = tempdir().expect("other dir");
        let imported = MetadataStore::new(other_dir.path()).expect("init other");
        imported
            .import_backup_from_path(&backup_path)
            .expect("import backup");
        assert_eq!(
            imported
                .get_folder_metadata("fld_series_webtoon")
                .and_then(|m| m.reading_preferences),
            Some(webtoon_prefs)
        );
    }
}
