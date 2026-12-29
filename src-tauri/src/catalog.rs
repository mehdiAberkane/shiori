use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::archives::{
    ArchiveReadIntent, compress_images_to_cbz, extract_archive_to_dir, inspect_archive,
    is_supported_archive_extension, read_archive_entry_arc, read_archive_entry_bytes,
};
use crate::catalog_index::{
    PersistedDir, PersistedImage, PersistedLibraryIndex, library_index_path, load_library_index,
    remove_library_index, save_library_index_atomic,
};
use crate::comic_info::{ComicInfo, read_comic_info_from_archive};
use crate::external_open::{ExternalOpenEvent, ValidatedExternalTarget};
use crate::folder_ops::{
    ConflictPolicy, FolderOpMode, FolderOpProgressEvent, FolderOpResult, NativeTrashHandler,
    TrashHandler, copy_dir_recursive_no_symlinks, count_regular_files_no_symlinks, move_dir_safe,
    resolve_destination_path, validate_folder_name, verify_regular_dir_under_root,
    verify_regular_entry_under_root,
};
use crate::margin_crop::{MarginCropRect, detect_margins_from_bytes, detect_margins_from_path};
use crate::metadata_store::{
    ImageFingerprintPart, MetadataStore, ScannedFolderFingerprint, compute_folder_fingerprint,
};
use crate::models::{
    DuplicateGroup, DuplicateItem, FolderEntry, FolderImagesUpdatedEvent, FolderLoadProgressEvent,
    ImageEntry, ImageMetadataPatch, ImageSearchHit, LibraryScanSummary, LibrarySummary,
    SUPPORTED_IMAGE_EXTENSIONS, ScanDoneEvent, ScanProgressEvent,
};
use crate::natural_sort::natural_cmp;
use crate::settings::ThumbnailCacheStats;
use crate::thumb_queue::{CancellationToken, QueuePriority, ThumbnailQueue};
use crate::thumbnails::{
    DEFAULT_MAX_THUMB_CACHE_BYTES, ThumbnailSize, cache_stem_for, cleanup_legacy_thumbnails,
    detect_animated_gif, enforce_cache_size_limit, enforce_cache_size_limit_throttled,
    get_or_create_thumbnail, get_or_create_thumbnail_from_bytes, get_or_create_thumbnail_sized,
    has_cached_thumbnail, library_cache_dir, notify_thumbnail_written, purge_library_thumbnails,
    safe_image_dimensions,
};
use crate::view_cache::ViewVariantCache;

const LIBRARIES_FILE_NAME: &str = "libraries.json";
const LIBRARIES_SCHEMA_VERSION: u32 = 2;
const THUMBNAILS_DIR_NAME: &str = "thumbnails";
pub const TEMP_SESSION_LIBRARY_ID: &str = "lib_temp_session";
const MAX_WARMED_COVERS_PER_SCAN: usize = 48;
const PROGRESS_EMIT_STEP: usize = 16;
/// Coalesce delay before persisting lazily enriched binary indexes so opening a folder
/// never rewrites the whole index during active thumbnail generation (SHI-148).
const INDEX_FLUSH_DEBOUNCE: Duration = Duration::from_secs(3);
/// Maximum number of folders indexed synchronously on the very first load of a newly added
/// library before handing the remainder off to background indexing (SHI-43).
pub const INITIAL_FAST_LOAD_FOLDER_LIMIT: usize = 30;
/// Maximum directory nesting depth traversed during library scanning (SHI-59).
pub const MAX_SCAN_DEPTH: usize = 64;

/// Abstraction over the native folder selection dialog so commands never receive
/// arbitrary filesystem paths from the frontend and tests can simulate picks cleanly.
pub trait FolderPicker: Send + Sync {
    fn pick_folder(&self) -> Option<PathBuf>;
}

pub struct NativeFolderPicker;

impl FolderPicker for NativeFolderPicker {
    fn pick_folder(&self) -> Option<PathBuf> {
        rfd::FileDialog::new().pick_folder()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredLibrary {
    id: String,
    name: String,
    canonical_root: PathBuf,
    display_root: String,
    added_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedLibrariesFile {
    version: u32,
    libraries: Vec<StoredLibrary>,
}

struct LoadedLibraries {
    libraries: Vec<StoredLibrary>,
    warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct VerifiedImageRecord {
    pub image_id: String,
    pub extension: &'static str,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub library_id: Arc<str>,
    pub absolute_path: PathBuf,
    pub library_root: Arc<PathBuf>,
    pub archive_entry_index: Option<usize>,
}

impl VerifiedImageRecord {
    /// Returns a path-independent cache identity (`file_name` or `archive_name:entry_index`)
    /// so renaming or moving a folder never invalidates already-generated thumbnails (SHI-140).
    #[must_use]
    pub fn thumb_cache_identity(&self) -> String {
        let leaf = self
            .absolute_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&self.image_id);
        match self.archive_entry_index {
            Some(idx) => format!("{leaf}:{idx}"),
            None => leaf.to_string(),
        }
    }
}

/// Compact representation of an image identifier: standard `img_<24 hex>` hashes are stored
/// inline as a 96-bit integer inside `u128` with zero heap allocation.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum CompactImageId {
    Hash96(u128),
    Custom(Box<str>),
}

impl CompactImageId {
    fn from_hash_input(input: &str) -> Self {
        Self::Hash96(hash_id_u128("img", input))
    }

    fn from_str_id(raw: &str) -> Self {
        if let Some(val) = parse_prefixed_id_u128("img", raw) {
            Self::Hash96(val)
        } else {
            Self::Custom(Box::from(raw))
        }
    }

    fn to_string_id(&self) -> String {
        match self {
            Self::Hash96(val) => format_prefixed_id_u128("img", *val),
            Self::Custom(s) => s.to_string(),
        }
    }
}

/// Compact in-memory image record: single heap allocation (`name`), static `&'static str`
/// extension, inline `u128` identifier, and lazy GIF animation detection state.
#[derive(Debug, Clone, PartialEq, Eq)]
struct StoredImage {
    id: CompactImageId,
    name: Box<str>,
    extension: &'static str,
    size_bytes: u64,
    modified_ms: u64,
    is_animated_gif: bool,
    gif_checked: bool,
    dims_checked: bool,
    width: Option<u32>,
    height: Option<u32>,
    archive_entry_index: Option<usize>,
}

impl StoredImage {
    fn to_image_entry(&self) -> ImageEntry {
        ImageEntry {
            id: self.id.to_string_id(),
            name: self.name.to_string(),
            extension: self.extension.to_string(),
            size_bytes: self.size_bytes,
            modified_ms: self.modified_ms,
            is_animated_gif: self.is_animated_gif,
            width: self.width,
            height: self.height,
        }
    }

    fn to_persisted(&self) -> PersistedImage {
        PersistedImage {
            id: self.id.to_string_id(),
            name: self.name.to_string(),
            extension: self.extension.to_string(),
            size_bytes: self.size_bytes,
            modified_ms: self.modified_ms,
            is_animated_gif: self.is_animated_gif,
            gif_checked: self.gif_checked,
            width: self.width,
            height: self.height,
            archive_entry_index: self.archive_entry_index,
        }
    }

    fn from_persisted(img: PersistedImage) -> Self {
        let extension = static_extension(&img.extension);
        let gif_checked = extension != "gif" || img.gif_checked;
        let dims_checked = img.width.is_some() && img.height.is_some();
        Self {
            id: CompactImageId::from_str_id(&img.id),
            name: img.name.into_boxed_str(),
            extension,
            size_bytes: img.size_bytes,
            modified_ms: img.modified_ms,
            is_animated_gif: img.is_animated_gif,
            gif_checked,
            dims_checked,
            width: img.width,
            height: img.height,
            archive_entry_index: img.archive_entry_index,
        }
    }
}

#[derive(Debug, Clone)]
struct CachedDirMeta {
    folder_id: String,
    name: String,
    dir_modified_ms: u64,
    dir_added_at_ms: u64,
}

#[derive(Debug, Clone)]
struct FolderDiskMeta {
    library_id: Arc<str>,
    library_root: Arc<PathBuf>,
    relative_path: Box<str>,
}

impl FolderDiskMeta {
    fn image_absolute_path(&self, file_name: &str, archive_entry_index: Option<usize>) -> PathBuf {
        let mut p = dir_abs_path(&self.library_root, &self.relative_path);
        if archive_entry_index.is_none() {
            p.push(file_name);
        }
        p
    }
}

struct LazyImageWork {
    id: CompactImageId,
    path: PathBuf,
    library_root: Arc<PathBuf>,
    needs_dims: bool,
    needs_gif: bool,
}

struct LazyImageUpdate {
    dims: Option<(u32, u32)>,
    is_animated_gif: Option<bool>,
}

type PrevImagesMap = HashMap<String, Arc<Vec<StoredImage>>>;

#[derive(Debug, Clone)]
struct ImageLocator {
    folder_id: Arc<str>,
    index: usize,
}

#[derive(Default)]
struct CatalogData {
    libraries: Vec<StoredLibrary>,
    summaries: HashMap<String, LibrarySummary>,
    folders_by_library: HashMap<String, Arc<Vec<FolderEntry>>>,
    folder_disk_meta: HashMap<String, FolderDiskMeta>,
    images_by_folder: HashMap<String, Arc<Vec<StoredImage>>>,
    images_by_id: HashMap<CompactImageId, ImageLocator>,
    dir_cache_by_library: HashMap<String, HashMap<String, CachedDirMeta>>,
}

#[derive(Default)]
struct IndexFlushInner {
    dirty_libs: HashSet<String>,
    shutdown: bool,
}

struct IndexFlushState {
    inner: Mutex<IndexFlushInner>,
    notify: Condvar,
}

pub struct CatalogService {
    data_dir: PathBuf,
    thumbnails_dir: Arc<PathBuf>,
    max_thumb_cache_bytes: Arc<AtomicU64>,
    cache_purge_lock: Arc<RwLock<()>>,
    thumb_queue: ThumbnailQueue,
    view_cache: ViewVariantCache,
    margin_cache: RwLock<HashMap<String, MarginCropRect>>,
    temp_session_root: RwLock<Option<PathBuf>>,
    metadata_store: Option<Arc<MetadataStore>>,
    picker: Box<dyn FolderPicker>,
    trash: Box<dyn TrashHandler>,
    startup_warnings: Vec<String>,
    state: Arc<RwLock<CatalogData>>,
    scan_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    index_flusher: Arc<IndexFlushState>,
    enrich_generation: Arc<AtomicU64>,
}

impl Drop for CatalogService {
    fn drop(&mut self) {
        {
            if let Ok(mut guard) = self.index_flusher.inner.lock() {
                guard.shutdown = true;
            }
            self.index_flusher.notify.notify_all();
        }
        self.flush_dirty_indexes();
    }
}

impl CatalogService {
    /// Creates the catalog service rooted in `data_dir`, restoring persisted library
    /// lists and binary indexes immediately without performing synchronous disk scans.
    ///
    /// # Errors
    ///
    /// Returns an error if the data directory cannot be initialized.
    pub fn new(data_dir: PathBuf, picker: Box<dyn FolderPicker>) -> Result<Self, String> {
        let svc = Self::init_internal(data_dir, picker, true)?;
        svc.hydrate_persisted_indexes_internal(true, |_| {});
        Ok(svc)
    }

    /// Creates the catalog service without touching library root filesystems or loading
    /// binary indexes synchronously, so the desktop window can appear immediately before
    /// [`Self::hydrate_persisted_indexes`] runs on a background thread (SHI-54).
    ///
    /// # Errors
    ///
    /// Returns an error if the data directory cannot be initialized.
    pub fn new_deferred(data_dir: PathBuf, picker: Box<dyn FolderPicker>) -> Result<Self, String> {
        Self::init_internal(data_dir, picker, false)
    }

    fn init_internal(
        data_dir: PathBuf,
        picker: Box<dyn FolderPicker>,
        verify_online: bool,
    ) -> Result<Self, String> {
        fs::create_dir_all(&data_dir)
            .map_err(|e| format!("failed to create app data directory: {e}"))?;
        let thumbnails_dir = data_dir.join(THUMBNAILS_DIR_NAME);
        fs::create_dir_all(&thumbnails_dir)
            .map_err(|e| format!("failed to create thumbnails cache directory: {e}"))?;

        let loaded = load_stored_libraries(&data_dir.join(LIBRARIES_FILE_NAME), verify_online);
        for warning in &loaded.warnings {
            eprintln!("[shiori] libraries.json warning: {warning}");
        }
        let stored = loaded.libraries;
        let initial_state = CatalogData {
            libraries: stored,
            ..CatalogData::default()
        };

        let state = Arc::new(RwLock::new(initial_state));
        let index_flusher = Arc::new(IndexFlushState {
            inner: Mutex::new(IndexFlushInner::default()),
            notify: Condvar::new(),
        });

        // Background trailing-edge debounced flusher for lazily enriched binary indexes
        // (e.g. image dimensions / GIF animation flags populated by `list_folder_images`).
        let bg_flusher = Arc::clone(&index_flusher);
        let bg_state = Arc::clone(&state);
        let bg_data_dir = data_dir.clone();
        let _ = std::thread::Builder::new()
            .name("shiori-index-flusher".to_string())
            .spawn(move || {
                let _ = crate::cpu_budget::lower_current_thread_priority(
                    crate::cpu_budget::WorkerPriority::Lowest,
                );
                loop {
                    let lib_ids: Vec<String> = {
                        let Ok(mut guard) = bg_flusher.inner.lock() else {
                            break;
                        };
                        while guard.dirty_libs.is_empty() && !guard.shutdown {
                            let Ok(next) = bg_flusher.notify.wait(guard) else {
                                return;
                            };
                            guard = next;
                        }
                        if guard.shutdown {
                            break;
                        }
                        let wait_res = bg_flusher.notify.wait_timeout(guard, INDEX_FLUSH_DEBOUNCE);
                        let Ok((mut after_wait, _)) = wait_res else {
                            break;
                        };
                        if after_wait.shutdown {
                            break;
                        }
                        after_wait.dirty_libs.drain().collect()
                    };
                    for lib_id in lib_ids {
                        persist_library_index_snapshot(&bg_data_dir, &bg_state, &lib_id);
                    }
                }
            });

        Ok(Self {
            data_dir,
            thumbnails_dir: Arc::new(thumbnails_dir),
            max_thumb_cache_bytes: Arc::new(AtomicU64::new(DEFAULT_MAX_THUMB_CACHE_BYTES)),
            cache_purge_lock: Arc::new(RwLock::new(())),
            thumb_queue: ThumbnailQueue::new(),
            view_cache: ViewVariantCache::default(),
            margin_cache: RwLock::new(HashMap::new()),
            temp_session_root: RwLock::new(None),
            metadata_store: None,
            picker,
            trash: Box::new(NativeTrashHandler),
            startup_warnings: loaded.warnings,
            state,
            scan_locks: Mutex::new(HashMap::new()),
            index_flusher,
            enrich_generation: Arc::new(AtomicU64::new(0)),
        })
    }

    fn library_scan_lock(&self, library_id: &str) -> Arc<Mutex<()>> {
        let mut guard = self.scan_locks.lock().expect("scan_locks mutex poisoned");
        Arc::clone(
            guard
                .entry(library_id.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    /// Loads persisted binary indexes for all registered libraries off the main thread,
    /// preparing each library's in-memory tables outside the write lock and notifying
    /// `on_done` as soon as each library is hydrated so the UI can display cached content
    /// immediately before incremental disk scanning completes.
    pub fn hydrate_persisted_indexes<D>(&self, on_done: D)
    where
        D: Fn(ScanDoneEvent) + Send + Sync,
    {
        self.hydrate_persisted_indexes_internal(false, on_done);
    }

    fn hydrate_persisted_indexes_internal<D>(&self, check_availability_now: bool, on_done: D)
    where
        D: Fn(ScanDoneEvent),
    {
        let libraries = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard.libraries.clone()
        };

        for lib in &libraries {
            let scan_lock = self.library_scan_lock(&lib.id);
            let _scan_guard = scan_lock.lock().expect("library scan lock poisoned");
            let started = Instant::now();
            if let Some(persisted) = load_library_index(&self.data_dir, &lib.id) {
                let scanned_dirs = hydrated_dirs_from_persisted(lib, persisted);
                let available = if check_availability_now {
                    lib.canonical_root.is_dir()
                } else {
                    true
                };
                let prepared = prepare_scanned_library_state(lib, scanned_dirs, available);
                let committed = {
                    let mut guard = self.state.write().expect("catalog state poisoned");
                    if !guard.libraries.iter().any(|l| l.id == lib.id) {
                        continue;
                    }
                    commit_prepared_library_state(prepared, &mut guard)
                };
                drop(committed.old_images);
                let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                on_done(ScanDoneEvent {
                    library_id: committed.summary.id,
                    library_name: committed.summary.name,
                    available: committed.summary.available,
                    folder_count: committed.summary.folder_count,
                    image_count: committed.summary.image_count,
                    scan_duration_ms: elapsed_ms,
                    changed: true,
                    migrated_metadata_count: 0,
                });
            }
        }
    }

    fn mark_library_index_dirty(&self, library_id: &str) {
        if library_id == TEMP_SESSION_LIBRARY_ID {
            return;
        }
        if let Ok(mut guard) = self.index_flusher.inner.lock() {
            guard.dirty_libs.insert(library_id.to_string());
        }
        self.index_flusher.notify.notify_all();
    }

    fn clear_library_index_dirty(&self, library_id: &str) {
        if let Ok(mut guard) = self.index_flusher.inner.lock() {
            guard.dirty_libs.remove(library_id);
        }
    }

    /// Synchronously persists any library binary indexes modified in memory (e.g. lazily
    /// populated image dimensions) to disk. Safe to call on window close or shutdown.
    pub fn flush_dirty_indexes(&self) {
        let lib_ids: Vec<String> = {
            let Ok(mut guard) = self.index_flusher.inner.lock() else {
                return;
            };
            guard.dirty_libs.drain().collect()
        };
        for lib_id in lib_ids {
            persist_library_index_snapshot(&self.data_dir, &self.state, &lib_id);
        }
    }

    /// Returns any non-fatal warnings raised while loading and validating `libraries.json`
    /// at startup (corrupted file backed up, invalid entries ignored).
    #[must_use]
    pub fn startup_warnings(&self) -> &[String] {
        &self.startup_warnings
    }

    /// Returns `(library_id, canonical_root)` for every registered library (used by `LibraryWatcher`).
    #[must_use]
    pub fn list_library_roots(&self) -> Vec<(String, PathBuf)> {
        self.state
            .read()
            .expect("catalog state poisoned")
            .libraries
            .iter()
            .map(|l| (l.id.clone(), l.canonical_root.clone()))
            .collect()
    }

    /// Returns the set of currently indexed folder IDs for `library_id`.
    #[must_use]
    pub fn folder_ids_for_library(&self, library_id: &str) -> HashSet<String> {
        self.state
            .read()
            .expect("catalog state poisoned")
            .folders_by_library
            .get(library_id)
            .map(|folders| folders.iter().map(|f| f.id.clone()).collect())
            .unwrap_or_default()
    }

    /// Overrides the recycle bin / trash handler (used in tests so temp folders never hit the OS bin).
    #[must_use]
    pub fn with_trash_handler(mut self, trash: Box<dyn TrashHandler>) -> Self {
        self.trash = trash;
        self
    }

    /// Attaches a unified [`MetadataStore`] so scanned folders automatically reconcile
    /// persisted metadata (progress, favorites, tags, ratings) across renames and moves.
    #[must_use]
    pub fn with_metadata_store(mut self, store: Arc<MetadataStore>) -> Self {
        self.metadata_store = Some(store);
        self
    }

    /// Configures the maximum disk budget (in bytes) for the sharded thumbnail cache.
    #[must_use]
    pub fn with_max_thumb_cache_bytes(self, max_bytes: u64) -> Self {
        self.max_thumb_cache_bytes
            .store(max_bytes, Ordering::Relaxed);
        self
    }

    /// Updates the maximum disk budget for the thumbnail cache dynamically and enforces it.
    pub fn set_max_thumb_cache_bytes(&self, max_bytes: u64) {
        self.max_thumb_cache_bytes
            .store(max_bytes, Ordering::Relaxed);
        let _ = enforce_cache_size_limit(&self.thumbnails_dir, max_bytes);
    }

    /// Returns total disk bytes and file count currently occupied by the thumbnail cache.
    #[must_use]
    pub fn thumbnail_cache_stats(&self) -> ThumbnailCacheStats {
        compute_dir_stats(&self.thumbnails_dir)
    }

    /// Clears all cached thumbnail files while preserving the root thumbnails directory.
    ///
    /// # Errors
    ///
    /// Returns an error string if the cache directory cannot be recreated.
    pub fn clear_thumbnail_cache(&self) -> Result<u64, String> {
        let stats = compute_dir_stats(&self.thumbnails_dir);
        if self.thumbnails_dir.exists() {
            let entries = fs::read_dir(&*self.thumbnails_dir)
                .map_err(|e| format!("failed to read thumbnail cache directory: {e}"))?;
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    let _ = fs::remove_dir_all(&path);
                } else {
                    let _ = fs::remove_file(&path);
                }
            }
        } else {
            fs::create_dir_all(&*self.thumbnails_dir)
                .map_err(|e| format!("failed to create thumbnail cache directory: {e}"))?;
        }
        Ok(stats.file_count)
    }

    /// Opens the native OS folder picker to select a quick-copy destination directory.
    #[must_use]
    pub fn pick_quick_copy_folder(&self) -> Option<PathBuf> {
        self.picker.pick_folder()
    }

    /// Copies a folder directly into the configured quick-copy destination directory
    /// (with automatic conflict renaming and anti-symlink protection).
    ///
    /// # Errors
    ///
    /// Returns an error if the source folder is unknown, the destination is invalid or
    /// inside the source directory, or the filesystem copy fails.
    pub fn quick_copy_folder(
        &self,
        folder_id: &str,
        dest_dir: &Path,
    ) -> Result<FolderOpResult, String> {
        self.quick_copy_folder_with_options(folder_id, dest_dir, true)
    }

    /// Copies a folder (or archive virtual folder) directly into `dest_dir`.
    ///
    /// When `allow_duplicate` is `false` and an entry with the same name already exists in
    /// `dest_dir`, no copy is performed and `FolderOpResult { skipped: true, final_name: src_name, .. }`
    /// is returned so the caller can ask the user for confirmation before creating a duplicate.
    ///
    /// # Errors
    ///
    /// Returns an error if the source folder is unknown, the destination is invalid or
    /// inside the source directory, or the filesystem copy fails.
    pub fn quick_copy_folder_with_options(
        &self,
        folder_id: &str,
        dest_dir: &Path,
        allow_duplicate: bool,
    ) -> Result<FolderOpResult, String> {
        let canonical_dest = fs::canonicalize(dest_dir)
            .map_err(|e| format!("quick-copy destination is unavailable: {e}"))?;
        if !canonical_dest.is_dir() {
            return Err("quick-copy destination is not a directory".to_string());
        }

        let (src_abs, src_name, src_lib_root) = {
            let guard = self.state.read().expect("catalog state poisoned");
            let meta = guard
                .folder_disk_meta
                .get(folder_id)
                .ok_or_else(|| "unknown source folder identifier".to_string())?;
            if meta.library_id.as_ref() == TEMP_SESSION_LIBRARY_ID {
                return Err("write operations are forbidden in a temporary session".to_string());
            }
            if meta.relative_path.is_empty() {
                return Err("cannot quick-copy a library root folder".to_string());
            }
            let abs = dir_abs_path(&meta.library_root, &meta.relative_path);
            let name = abs
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .ok_or_else(|| "invalid folder name".to_string())?;
            (abs, name, Arc::clone(&meta.library_root))
        };

        let is_dir = verify_regular_entry_under_root(&src_abs, &src_lib_root)?;
        let verified_src = fs::canonicalize(&src_abs)
            .map_err(|e| format!("failed to canonicalize source folder: {e}"))?;

        if is_dir && canonical_dest.starts_with(&verified_src) {
            return Err("cannot copy a folder into itself or a subfolder".to_string());
        }

        if !allow_duplicate && canonical_dest.join(&src_name).exists() {
            return Ok(FolderOpResult {
                operation: "quick_copy_folder".to_string(),
                source_folder_id: folder_id.to_string(),
                affected_library_ids: Vec::new(),
                files_processed: 0,
                skipped: true,
                final_name: src_name,
            });
        }

        let (final_name, files_processed) = if is_dir {
            let Some((final_dest, resolved_name)) =
                resolve_destination_path(&canonical_dest, &src_name, ConflictPolicy::Rename)?
            else {
                return Err("quick-copy destination conflict".to_string());
            };
            let mut count = 0usize;
            copy_dir_recursive_no_symlinks(&verified_src, &final_dest, &mut count, &|_| {})?;
            (resolved_name, count)
        } else {
            // Virtual folder backed by a regular archive file (.cbz/.zip/.7z/.cb7)
            let final_dest = resolve_unique_file_path(&canonical_dest, &src_name);
            let resolved_name = final_dest
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or(src_name);
            fs::copy(&verified_src, &final_dest)
                .map_err(|e| format!("failed to copy archive: {e}"))?;
            (resolved_name, 1usize)
        };

        // If the quick-copy destination belongs to a registered library, rescan it so UI updates
        let affected_lib_id = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .libraries
                .iter()
                .find(|l| canonical_dest.starts_with(&l.canonical_root))
                .map(|l| l.id.clone())
        };
        let mut affected_library_ids = Vec::new();
        if let Some(lib_id) = affected_lib_id {
            let _ = self.rescan_library(&lib_id);
            affected_library_ids.push(lib_id);
        }

        Ok(FolderOpResult {
            operation: "quick_copy_folder".to_string(),
            source_folder_id: folder_id.to_string(),
            affected_library_ids,
            files_processed,
            skipped: false,
            final_name,
        })
    }

    /// Copies a single verified image directly into the configured quick-copy destination
    /// directory (renaming `name (2).ext` on collision).
    ///
    /// # Errors
    ///
    /// Returns an error if the image is unknown, the destination is unavailable, or copy fails.
    pub fn quick_copy_image(
        &self,
        image_id: &str,
        dest_dir: &Path,
    ) -> Result<FolderOpResult, String> {
        let canonical_dest = fs::canonicalize(dest_dir)
            .map_err(|e| format!("quick-copy destination is unavailable: {e}"))?;
        if !canonical_dest.is_dir() {
            return Err("quick-copy destination is not a directory".to_string());
        }

        let rec = self
            .resolve_verified_image(image_id)
            .map_err(|_| "unknown or inaccessible image identifier".to_string())?;
        let raw_file_name = if rec.archive_entry_index.is_some() {
            let guard = self.state.read().expect("catalog state poisoned");
            let compact = CompactImageId::from_str_id(image_id);
            guard
                .images_by_id
                .get(&compact)
                .and_then(|loc| {
                    guard
                        .images_by_folder
                        .get(loc.folder_id.as_ref())?
                        .get(loc.index)
                })
                .map(|img| img.name.to_string())
                .unwrap_or_else(|| format!("page.{}", rec.extension))
        } else {
            rec.absolute_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .ok_or_else(|| "invalid image filename".to_string())?
        };
        let file_name =
            crate::archives::sanitize_archive_output_filename(&raw_file_name, rec.extension);
        let final_dest = resolve_unique_file_path(&canonical_dest, &file_name);
        if final_dest.parent() != Some(canonical_dest.as_path()) {
            return Err("quick-copy output path escaped destination directory".to_string());
        }
        let final_name = final_dest
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or(file_name);

        if let Some(entry_idx) = rec.archive_entry_index {
            let bytes = read_archive_entry_bytes(&rec.absolute_path, entry_idx)
                .map_err(|e| format!("failed to extract image from archive: {e}"))?;
            fs::write(&final_dest, bytes).map_err(|e| format!("failed to write image: {e}"))?;
        } else {
            fs::copy(&rec.absolute_path, &final_dest)
                .map_err(|e| format!("failed to copy image: {e}"))?;
        }

        let affected_lib_id = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .libraries
                .iter()
                .find(|l| canonical_dest.starts_with(&l.canonical_root))
                .map(|l| l.id.clone())
        };
        let mut affected_library_ids = Vec::new();
        if let Some(lib_id) = affected_lib_id {
            let _ = self.rescan_library(&lib_id);
            affected_library_ids.push(lib_id);
        }

        let source_folder_id = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .images_by_id
                .get(&CompactImageId::from_str_id(image_id))
                .map_or_else(
                    || rec.library_id.to_string(),
                    |loc| loc.folder_id.to_string(),
                )
        };

        Ok(FolderOpResult {
            operation: "quick_copy_image".to_string(),
            source_folder_id,
            affected_library_ids,
            files_processed: 1,
            skipped: false,
            final_name,
        })
    }

    /// Searches indexed image filenames across all registered libraries (case-insensitive).
    #[must_use]
    pub fn search_global_images(&self, query: &str, limit: usize) -> Vec<ImageSearchHit> {
        let needle = query.trim().to_ascii_lowercase();
        if needle.is_empty() || limit == 0 {
            return Vec::new();
        }
        let max_hits = limit.min(100);
        let guard = self.state.read().expect("catalog state poisoned");
        let lib_names: HashMap<&str, &str> = guard
            .libraries
            .iter()
            .map(|l| (l.id.as_str(), l.name.as_str()))
            .collect();

        let mut hits = Vec::new();
        for (lib_id, folders) in &guard.folders_by_library {
            let lib_name = lib_names
                .get(lib_id.as_str())
                .copied()
                .unwrap_or("Bibliothèque");
            for folder in folders.iter() {
                if folder.image_count == 0 {
                    continue;
                }
                let Some(images) = guard.images_by_folder.get(&folder.id) else {
                    continue;
                };
                for (page_index, img) in images.iter().enumerate() {
                    if img.name.to_ascii_lowercase().contains(&needle) {
                        hits.push(ImageSearchHit {
                            image_id: img.id.to_string_id(),
                            image_name: img.name.to_string(),
                            page_index,
                            folder_id: folder.id.clone(),
                            folder_name: folder.name.clone(),
                            library_id: lib_id.clone(),
                            library_name: lib_name.to_string(),
                        });
                        if hits.len() >= max_hits {
                            return hits;
                        }
                    }
                }
            }
        }
        hits
    }

    #[must_use]
    pub fn thumbnails_dir(&self) -> &Path {
        &self.thumbnails_dir
    }

    #[must_use]
    pub fn max_thumb_cache_bytes(&self) -> u64 {
        self.max_thumb_cache_bytes.load(Ordering::Relaxed)
    }

    #[must_use]
    pub fn thumb_queue(&self) -> &ThumbnailQueue {
        &self.thumb_queue
    }

    /// Opportunistically warms up to `max_count` missing grid thumbnails for `folder_id`
    /// using `QueuePriority::Prefetch` (`WorkerPriority::Lowest`), yielding immediately to
    /// any interactive `/view` or visible `/thumb` request (SHI-154).
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is unknown.
    pub fn warm_folder_thumbnails(
        &self,
        folder_id: &str,
        max_count: usize,
    ) -> Result<usize, String> {
        let cap = max_count.clamp(1, 200);
        let records = {
            let guard = self.state.read().expect("catalog state poisoned");
            let Some(imgs) = guard.images_by_folder.get(folder_id) else {
                return Err("unknown folder identifier".to_string());
            };
            let Some(folder_meta) = guard.folder_disk_meta.get(folder_id) else {
                return Err("unknown folder identifier".to_string());
            };
            let base_dir = if folder_meta.relative_path.is_empty() {
                folder_meta.library_root.as_ref().clone()
            } else {
                folder_meta
                    .library_root
                    .join(folder_meta.relative_path.as_ref())
            };
            let mut list = Vec::with_capacity(imgs.len().min(cap));
            for img in imgs.iter().take(cap) {
                let abs_path = if img.archive_entry_index.is_some() {
                    base_dir.clone()
                } else {
                    base_dir.join(img.name.as_ref())
                };
                list.push((
                    folder_meta.library_id.to_string(),
                    img.id.to_string_id(),
                    abs_path,
                    img.extension,
                    img.size_bytes,
                    img.modified_ms,
                    img.archive_entry_index,
                ));
            }
            list
        };

        let mut warmed = 0usize;
        let max_cache = self.max_thumb_cache_bytes.load(Ordering::Relaxed);
        for (lib_id, image_id, abs_path, ext, size_bytes, modified_ms, entry_idx) in records {
            let lib_cache = library_cache_dir(&self.thumbnails_dir, &lib_id);
            if has_cached_thumbnail(
                &lib_cache,
                &image_id,
                size_bytes,
                modified_ms,
                ThumbnailSize::Grid,
            ) {
                continue;
            }
            let cache_key = cache_stem_for(&image_id, size_bytes, modified_ms, ThumbnailSize::Grid);
            let estimated = ThumbnailQueue::estimate_decode_memory(size_bytes);
            let cancel = CancellationToken::new();
            let res = self.thumb_queue.run_deduplicated_with_priority(
                &cache_key,
                estimated,
                QueuePriority::Prefetch,
                &cancel,
                || {
                    if let Some(idx) = entry_idx {
                        let raw = read_archive_entry_bytes(&abs_path, idx)?;
                        get_or_create_thumbnail_from_bytes(
                            &lib_cache,
                            &image_id,
                            &raw,
                            ext,
                            size_bytes,
                            modified_ms,
                            ThumbnailSize::Grid,
                        )
                    } else {
                        get_or_create_thumbnail_sized(
                            &lib_cache,
                            &image_id,
                            &abs_path,
                            ext,
                            size_bytes,
                            modified_ms,
                            ThumbnailSize::Grid,
                        )
                    }
                },
            );
            if let Ok((bytes, _)) = res {
                notify_thumbnail_written(&self.thumbnails_dir, bytes.len() as u64, max_cache);
                warmed += 1;
            }
        }
        Ok(warmed)
    }

    #[must_use]
    pub fn view_cache(&self) -> &ViewVariantCache {
        &self.view_cache
    }

    #[must_use]
    pub fn list_libraries(&self) -> Vec<LibrarySummary> {
        let guard = self.state.read().expect("catalog state poisoned");
        guard
            .libraries
            .iter()
            .map(|stored| {
                guard
                    .summaries
                    .get(&stored.id)
                    .cloned()
                    .unwrap_or_else(|| LibrarySummary {
                        id: stored.id.clone(),
                        name: stored.name.clone(),
                        root_display: stored.display_root.clone(),
                        available: true,
                        folder_count: 0,
                        image_count: 0,
                        added_at_ms: stored.added_at_ms,
                    })
            })
            .collect()
    }

    /// Opens the Rust-side native folder dialog, validates the chosen directory,
    /// persists the library list atomically, and runs a multi-threaded scan.
    ///
    /// # Errors
    ///
    /// Returns an error if the chosen directory is a symlink, a drive root,
    /// overlaps an existing library, or cannot be persisted.
    pub fn add_library_via_dialog(&self) -> Result<Option<LibraryScanSummary>, String> {
        let Some(chosen) = self.picker.pick_folder() else {
            return Ok(None);
        };
        let summary = self.register_and_scan_root(&chosen)?;
        Ok(Some(summary))
    }

    /// Opens the Rust-side native folder dialog, validates and persists the library root,
    /// then synchronously scans only the first [`INITIAL_FAST_LOAD_FOLDER_LIMIT`] (30) folders
    /// in natural BFS order so the UI becomes interactive immediately.
    ///
    /// Returns `(summary, has_more)`: when `has_more` is `true`, the caller should trigger
    /// `rescan_library_with_progress` on a background task to index the remaining folders.
    ///
    /// # Errors
    ///
    /// Returns an error if the chosen directory is invalid, overlaps an existing library,
    /// or cannot be persisted.
    pub fn add_library_via_dialog_progressive(
        &self,
    ) -> Result<Option<(LibraryScanSummary, bool)>, String> {
        let Some(chosen) = self.picker.pick_folder() else {
            return Ok(None);
        };
        let added_at_ms = now_epoch_ms();
        let stored = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            let stored = validate_online_library_root(&chosen, &guard.libraries, added_at_ms)?;
            guard.libraries.push(stored.clone());
            save_stored_libraries_atomic(
                &self.data_dir.join(LIBRARIES_FILE_NAME),
                &guard.libraries,
            )?;
            stored
        };

        let (summary, has_more) =
            self.scan_stored_library_initial_batch(&stored, INITIAL_FAST_LOAD_FOLDER_LIMIT)?;
        Ok(Some((summary, has_more)))
    }

    fn scan_stored_library_initial_batch(
        &self,
        stored: &StoredLibrary,
        max_child_folders: usize,
    ) -> Result<(LibraryScanSummary, bool), String> {
        let started = Instant::now();
        let root_meta = fs::symlink_metadata(&stored.canonical_root)
            .map_err(|_| "library folder is currently unavailable".to_string())?;
        if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
            return Err("library root is no longer a regular directory".to_string());
        }

        let root_modified_ms = root_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| u64::try_from(d.as_millis()).ok())
            .unwrap_or(0);

        let max_total_dirs = max_child_folders.saturating_add(1);
        let (scanned_dirs, has_more) = scan_dirs_bfs_limited(
            &stored.id,
            &stored.canonical_root,
            root_modified_ms,
            max_total_dirs,
        );

        let prepared = prepare_scanned_library_state(stored, scanned_dirs, true);
        let committed = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            commit_prepared_library_state(prepared, &mut guard)
        };
        drop(committed.old_images);
        let library_summary = committed.summary;
        let folder_entries = committed.folders;

        // Only persist the binary index immediately if this initial batch already covered
        // the entire library; otherwise the background full rescan will persist it.
        let migrated_metadata_count = if !has_more {
            self.rescan_library_with_progress(&stored.id, |_| {})
                .map_or(0, |(s, _)| s.migrated_metadata_count)
        } else {
            0
        };

        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok((
            LibraryScanSummary {
                library: library_summary,
                folders: folder_entries,
                scan_duration_ms: elapsed_ms,
                thumbnails_warmed: 0,
                migrated_metadata_count,
            },
            has_more,
        ))
    }

    /// Removes a library by its identifier and persists the updated list.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` does not exist or persistence fails.
    pub fn remove_library(&self, library_id: &str) -> Result<Vec<LibrarySummary>, String> {
        let libraries_snapshot = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            let before = guard.libraries.len();
            guard.libraries.retain(|l| l.id != library_id);
            if guard.libraries.len() == before {
                return Err("unknown library identifier".to_string());
            }
            if let Some(folders) = guard.folders_by_library.remove(library_id) {
                for folder in folders.iter() {
                    guard.folder_disk_meta.remove(&folder.id);
                    if let Some(images) = guard.images_by_folder.remove(&folder.id) {
                        for img in images.iter() {
                            guard.images_by_id.remove(&img.id);
                        }
                    }
                }
            }
            guard.summaries.remove(library_id);
            guard.dir_cache_by_library.remove(library_id);
            guard.libraries.clone()
        };
        // Perform disk I/O strictly outside the catalog write lock so shiori:// requests
        // never stall while libraries.json or index files are written/removed (SHI-100).
        save_stored_libraries_atomic(
            &self.data_dir.join(LIBRARIES_FILE_NAME),
            &libraries_snapshot,
        )?;
        remove_library_index(&self.data_dir, library_id);
        self.clear_library_index_dirty(library_id);
        let _purge_guard = self
            .cache_purge_lock
            .write()
            .expect("cache purge lock poisoned");
        let _ = purge_library_thumbnails(&self.thumbnails_dir, library_id);
        Ok(self.list_libraries())
    }

    /// Re-runs the incremental multi-threaded scan for an existing library identifier.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` is unknown or its root is currently unavailable.
    pub fn rescan_library(&self, library_id: &str) -> Result<LibraryScanSummary, String> {
        let (summary, _changed) = self.rescan_library_with_progress(library_id, |_| {})?;
        Ok(summary)
    }

    /// Re-runs the incremental multi-threaded scan for an existing library identifier,
    /// reporting directory progress via `on_progress` and returning whether the index changed.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` is unknown or its root is currently unavailable.
    pub fn rescan_library_with_progress<F>(
        &self,
        library_id: &str,
        on_progress: F,
    ) -> Result<(LibraryScanSummary, bool), String>
    where
        F: Fn(ScanProgressEvent) + Send + Sync,
    {
        let stored = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .libraries
                .iter()
                .find(|l| l.id == library_id)
                .cloned()
                .ok_or_else(|| "unknown library identifier".to_string())?
        };
        self.scan_stored_library_with_progress(&stored, true, &on_progress)
    }

    /// Targeted rescan for a small set of filesystem paths reported by `LibraryWatcher` (SHI-144).
    ///
    /// When all touched paths belong to already-indexed leaf directories and only direct image
    /// files changed (no new/deleted subdirectories or archives), rescans ONLY those directories
    /// in `O(touched_dirs)` instead of traversing the whole library tree. Falls back seamlessly
    /// to a full incremental `rescan_library_with_progress` on any structural change.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` is unknown or its root is unavailable.
    pub fn rescan_touched_paths(
        &self,
        library_id: &str,
        touched_paths: &HashSet<PathBuf>,
    ) -> Result<(LibraryScanSummary, bool, Vec<String>), String> {
        if touched_paths.is_empty() || touched_paths.len() > 64 {
            let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
            return Ok((summary, changed, Vec::new()));
        }

        let stored = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .libraries
                .iter()
                .find(|l| l.id == library_id)
                .cloned()
                .ok_or_else(|| "unknown library identifier".to_string())?
        };

        // Map each touched path to its candidate target directory relative to library root.
        let mut target_rels: HashSet<String> = HashSet::new();
        for raw_path in touched_paths {
            if raw_path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(is_supported_archive_extension)
            {
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            }
            let dir_candidate = if raw_path.is_dir() {
                raw_path.as_path()
            } else if let Some(parent) = raw_path.parent() {
                parent
            } else {
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            };
            let canonical_dir =
                fs::canonicalize(dir_candidate).unwrap_or_else(|_| dir_candidate.to_path_buf());
            let Ok(rel_path) = canonical_dir.strip_prefix(&stored.canonical_root) else {
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            };
            let rel_str = rel_path
                .components()
                .filter_map(|c| match c {
                    Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("/");
            target_rels.insert(rel_str);
        }

        let scan_lock = self.library_scan_lock(&stored.id);
        let _scan_guard = scan_lock.lock().expect("library scan lock poisoned");

        // Verify every target dir is already indexed and has no child folders (leaf dir).
        let targets: Vec<(String, String, PathBuf, Arc<Vec<StoredImage>>)> = {
            let guard = self.state.read().expect("catalog state poisoned");
            let Some(dir_cache) = guard.dir_cache_by_library.get(&stored.id) else {
                drop(guard);
                drop(_scan_guard);
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            };
            let Some(folders_arc) = guard.folders_by_library.get(&stored.id) else {
                drop(guard);
                drop(_scan_guard);
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            };
            let mut resolved = Vec::with_capacity(target_rels.len());
            for rel in &target_rels {
                let Some(meta) = dir_cache.get(rel) else {
                    drop(guard);
                    drop(_scan_guard);
                    let (summary, changed) =
                        self.rescan_library_with_progress(library_id, |_| {})?;
                    return Ok((summary, changed, Vec::new()));
                };
                let is_leaf = folders_arc
                    .iter()
                    .find(|f| f.id == meta.folder_id)
                    .is_some_and(|f| {
                        f.subfolder_count == 0
                            && !Path::new(&f.name)
                                .extension()
                                .and_then(|e| e.to_str())
                                .is_some_and(is_supported_archive_extension)
                    });
                if !is_leaf {
                    drop(guard);
                    drop(_scan_guard);
                    let (summary, changed) =
                        self.rescan_library_with_progress(library_id, |_| {})?;
                    return Ok((summary, changed, Vec::new()));
                }
                let abs_dir = if rel.is_empty() {
                    stored.canonical_root.clone()
                } else {
                    stored.canonical_root.join(rel)
                };
                let prev_imgs = guard
                    .images_by_folder
                    .get(&meta.folder_id)
                    .cloned()
                    .unwrap_or_else(|| Arc::new(Vec::new()));
                resolved.push((rel.clone(), meta.folder_id.clone(), abs_dir, prev_imgs));
            }
            resolved
        };

        let started = Instant::now();
        let mut updates: Vec<(String, String, u64, Arc<Vec<StoredImage>>)> = Vec::new();
        let mut any_changed = false;

        for (rel, folder_id, abs_dir, prev_imgs) in targets {
            let Ok(dir_meta) = fs::symlink_metadata(&abs_dir) else {
                drop(_scan_guard);
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            };
            if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
                drop(_scan_guard);
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            }
            let Ok(read_dir) = fs::read_dir(&abs_dir) else {
                drop(_scan_guard);
                let (summary, changed) = self.rescan_library_with_progress(library_id, |_| {})?;
                return Ok((summary, changed, Vec::new()));
            };

            let prev_by_name: HashMap<&str, &StoredImage> = prev_imgs
                .iter()
                .map(|img| (img.name.as_ref(), img))
                .collect();
            let mut new_images: Vec<StoredImage> = Vec::new();

            for entry in read_dir.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                if ft.is_dir() {
                    // Structural change (new subdirectory inside leaf folder) -> full rescan.
                    drop(_scan_guard);
                    let (summary, changed) =
                        self.rescan_library_with_progress(library_id, |_| {})?;
                    return Ok((summary, changed, Vec::new()));
                }
                if !ft.is_file() {
                    continue;
                }
                let path = entry.path();
                if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(is_supported_archive_extension)
                {
                    drop(_scan_guard);
                    let (summary, changed) =
                        self.rescan_library_with_progress(library_id, |_| {})?;
                    return Ok((summary, changed, Vec::new()));
                }
                let Some(ext) = supported_extension(&path) else {
                    continue;
                };
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if is_reparse_point(&meta) || meta.len() == 0 {
                    continue;
                }
                let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                let modified_ms = extract_modified_ms(&meta);
                let size_bytes = meta.len();
                let img_rel = if rel.is_empty() {
                    file_name.to_string()
                } else {
                    format!("{rel}/{file_name}")
                };
                let image_id = CompactImageId::from_hash_input(&format!("{}:{img_rel}", stored.id));

                let reused = prev_by_name.get(file_name).filter(|prev| {
                    prev.size_bytes == size_bytes && prev.modified_ms == modified_ms
                });
                new_images.push(StoredImage {
                    id: image_id,
                    name: Box::from(file_name),
                    extension: ext,
                    size_bytes,
                    modified_ms,
                    is_animated_gif: reused.is_some_and(|p| p.is_animated_gif),
                    gif_checked: reused.map_or(ext != "gif", |p| p.gif_checked),
                    dims_checked: reused.is_some_and(|p| p.dims_checked),
                    width: reused.and_then(|p| p.width),
                    height: reused.and_then(|p| p.height),
                    archive_entry_index: None,
                });
            }

            new_images.sort_by(|a, b| natural_cmp(&a.name, &b.name));
            let dir_changed = new_images.len() != prev_imgs.len()
                || new_images.iter().zip(prev_imgs.iter()).any(|(a, b)| {
                    a.id != b.id || a.size_bytes != b.size_bytes || a.modified_ms != b.modified_ms
                });
            if dir_changed {
                any_changed = true;
            }
            let dir_modified_ms = extract_modified_ms(&dir_meta);
            updates.push((rel, folder_id, dir_modified_ms, Arc::new(new_images)));
        }

        let mut touched_ids: Vec<String> = Vec::with_capacity(updates.len());
        let (summary, folders_out) = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            if any_changed {
                for (rel, folder_id, dir_modified_ms, new_imgs) in &updates {
                    touched_ids.push(folder_id.clone());
                    if let Some(old_imgs) = guard.images_by_folder.get(folder_id).cloned() {
                        for old in old_imgs.iter() {
                            guard.images_by_id.remove(&old.id);
                        }
                    }
                    let folder_id_arc: Arc<str> = Arc::from(folder_id.as_str());
                    for (idx, img) in new_imgs.iter().enumerate() {
                        guard.images_by_id.insert(
                            img.id.clone(),
                            ImageLocator {
                                folder_id: Arc::clone(&folder_id_arc),
                                index: idx,
                            },
                        );
                    }
                    guard
                        .images_by_folder
                        .insert(folder_id.clone(), Arc::clone(new_imgs));
                    if let Some(dir_cache) = guard.dir_cache_by_library.get_mut(&stored.id)
                        && let Some(entry) = dir_cache.get_mut(rel)
                    {
                        entry.dir_modified_ms = *dir_modified_ms;
                    }
                    if let Some(folders_arc) = guard.folders_by_library.get_mut(&stored.id) {
                        let folders_mut = Arc::make_mut(folders_arc);
                        if let Some(f) = folders_mut.iter_mut().find(|f| f.id == *folder_id) {
                            f.image_count = new_imgs.len();
                            f.cover_image_id =
                                select_smart_cover_image(new_imgs).map(|i| i.id.to_string_id());
                            let names: Vec<&str> =
                                new_imgs.iter().map(|i| i.name.as_ref()).collect();
                            f.missing_pages = detect_missing_page_numbers(&names);
                        }
                    }
                }
                let total_images: usize = guard
                    .folders_by_library
                    .get(&stored.id)
                    .map_or(0, |fs| fs.iter().map(|f| f.image_count).sum());
                if let Some(sum) = guard.summaries.get_mut(&stored.id) {
                    sum.image_count = total_images;
                }
            }
            let sum = guard
                .summaries
                .get(&stored.id)
                .cloned()
                .ok_or_else(|| "library summary missing".to_string())?;
            let folders_vec = guard
                .folders_by_library
                .get(&stored.id)
                .map_or_else(Vec::new, |arc| arc.as_ref().clone());
            (sum, folders_vec)
        };

        if any_changed {
            self.mark_library_index_dirty(&stored.id);
        }

        let scan_duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok((
            LibraryScanSummary {
                library: summary,
                folders: folders_out,
                scan_duration_ms,
                thumbnails_warmed: 0,
                migrated_metadata_count: 0,
            },
            any_changed,
            touched_ids,
        ))
    }

    /// Incrementally scans all registered libraries (typically spawned in a background task
    /// after window startup), invoking `on_progress` and `on_done` for each library.
    pub fn scan_all_libraries_in_background<P, D>(&self, on_progress: P, on_done: D)
    where
        P: Fn(ScanProgressEvent) + Send + Sync,
        D: Fn(ScanDoneEvent) + Send + Sync,
    {
        let _ = cleanup_legacy_thumbnails(&self.thumbnails_dir);
        let _ = enforce_cache_size_limit(
            &self.thumbnails_dir,
            self.max_thumb_cache_bytes.load(Ordering::Relaxed),
        );

        let libraries = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard.libraries.clone()
        };

        for stored in libraries {
            match self.scan_stored_library_with_progress(&stored, false, &on_progress) {
                Ok((summary, changed)) => {
                    on_done(ScanDoneEvent {
                        library_id: summary.library.id,
                        library_name: summary.library.name,
                        available: summary.library.available,
                        folder_count: summary.library.folder_count,
                        image_count: summary.library.image_count,
                        scan_duration_ms: summary.scan_duration_ms,
                        changed,
                        migrated_metadata_count: summary.migrated_metadata_count,
                    });
                }
                Err(_) => {
                    let existing = {
                        let guard = self.state.read().expect("catalog state poisoned");
                        guard.summaries.get(&stored.id).cloned()
                    };
                    let (folder_count, image_count) =
                        existing.map_or((0, 0), |s| (s.folder_count, s.image_count));
                    on_done(ScanDoneEvent {
                        library_id: stored.id,
                        library_name: stored.name,
                        available: false,
                        folder_count,
                        image_count,
                        scan_duration_ms: 0,
                        changed: false,
                        migrated_metadata_count: 0,
                    });
                }
            }
        }
    }

    /// Lists all indexed folders for a library in natural sort order.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` is unknown.
    pub fn list_library_folders(&self, library_id: &str) -> Result<Vec<FolderEntry>, String> {
        let mut folders = {
            let guard = self.state.read().expect("catalog state poisoned");
            let is_known_library = guard.libraries.iter().any(|l| l.id == library_id)
                || (library_id == TEMP_SESSION_LIBRARY_ID
                    && guard.folders_by_library.contains_key(library_id));
            if !is_known_library {
                return Err("unknown library identifier".to_string());
            }
            guard
                .folders_by_library
                .get(library_id)
                .map_or_else(Vec::new, |arc| arc.as_ref().clone())
        };
        if let Some(store) = &self.metadata_store {
            let custom_covers = store.custom_covers_map();
            if !custom_covers.is_empty() {
                let guard = self.state.read().expect("catalog state poisoned");
                for folder in &mut folders {
                    if let Some(custom_id) = custom_covers.get(&folder.id)
                        && guard
                            .images_by_id
                            .contains_key(&CompactImageId::from_str_id(custom_id))
                    {
                        folder.cover_image_id = Some(custom_id.clone());
                    }
                }
            }
        }
        // Populate immutable `?v=<modified_ms>-<size_bytes>` cover version for every folder (SHI-149).
        {
            let guard = self.state.read().expect("catalog state poisoned");
            for folder in &mut folders {
                if let Some(ref cover_id) = folder.cover_image_id
                    && let Some(loc) = guard
                        .images_by_id
                        .get(&CompactImageId::from_str_id(cover_id))
                    && let Some(imgs) = guard.images_by_folder.get(loc.folder_id.as_ref())
                    && let Some(img) = imgs.get(loc.index)
                {
                    folder.cover_version = Some(format!("{}-{}", img.modified_ms, img.size_bytes));
                }
            }
        }
        Ok(folders)
    }

    /// Opens a validated external folder, image, or archive target (from OS Explorer,
    /// CLI arguments, or native drag-and-drop). If the target is already inside a registered
    /// library, it resolves directly to that library; otherwise it creates an ephemeral
    /// in-memory temporary session without persisting to `libraries.json`.
    ///
    /// # Errors
    ///
    /// Returns an error if the target directory cannot be scanned or contains no resolvable folder.
    pub fn open_external_target(
        &self,
        target: &ValidatedExternalTarget,
    ) -> Result<ExternalOpenEvent, String> {
        // 1. Check whether target.root_dir already belongs to a registered library
        let matching_lib: Option<(String, PathBuf, String)> = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .libraries
                .iter()
                .find(|lib| {
                    target.root_dir == lib.canonical_root
                        || target.root_dir.starts_with(&lib.canonical_root)
                })
                .map(|lib| (lib.id.clone(), lib.canonical_root.clone(), lib.name.clone()))
        };

        if let Some((lib_id, lib_root, lib_name)) = matching_lib {
            let rel_base = target
                .root_dir
                .strip_prefix(&lib_root)
                .ok()
                .map(|p| {
                    p.components()
                        .filter_map(|c| match c {
                            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("/")
                })
                .unwrap_or_default();
            let desired_rel = match &target.target_archive_name {
                Some(archive) if rel_base.is_empty() => archive.clone(),
                Some(archive) => format!("{rel_base}/{archive}"),
                None => rel_base,
            };

            // Rescan if the folder is not yet indexed (e.g. newly added folder)
            let existing = self.find_folder_and_page(
                &lib_id,
                &desired_rel,
                target.target_image_name.as_deref(),
            );
            let (folder_id, page_index, folder_name) = if let Some(found) = existing {
                found
            } else {
                let _ = self.rescan_library(&lib_id);
                self.find_folder_and_page(
                    &lib_id,
                    &desired_rel,
                    target.target_image_name.as_deref(),
                )
                .ok_or_else(|| "target folder not found in registered library".to_string())?
            };

            return Ok(ExternalOpenEvent {
                library_id: lib_id,
                folder_id,
                page_index,
                is_temporary: false,
                display_name: if folder_name.is_empty() {
                    lib_name
                } else {
                    folder_name
                },
            });
        }

        // 2. Open as an ephemeral temporary session (not persisted to libraries.json).
        // Derive a canonical-path-scoped ID prefix so two distinct external folders never
        // share the same folder/image IDs or overwrite each other's reading progress (SHI-96).
        self.dismiss_temporary_session();
        let temp_id_scope = hash_prefixed_id(
            "tmp",
            &target.root_dir.to_string_lossy().to_ascii_lowercase(),
        );

        let (display_name, scanned_dirs, promotable_root) =
            if let Some(ref archive_name) = target.target_archive_name {
                // Single archive opened from Explorer: inspect ONLY this archive file,
                // never sibling archives or subdirectories in the parent folder (SHI-49).
                let archive_path = target.root_dir.join(archive_name);
                let archive_meta = fs::symlink_metadata(&archive_path)
                    .map_err(|_| "external archive no longer exists".to_string())?;
                if is_reparse_point(&archive_meta) || !archive_meta.is_file() {
                    return Err("external archive must be a regular file".to_string());
                }
                let archive_mtime = archive_meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .and_then(|d| u64::try_from(d.as_millis()).ok())
                    .unwrap_or(0);
                let archive_added = extract_added_at_ms(&archive_meta, archive_mtime);
                let entries = inspect_archive(&archive_path)?;
                let arc_imgs: Vec<StoredImage> = entries
                    .into_iter()
                    .map(|item| {
                        let img_id = CompactImageId::from_hash_input(&format!(
                            "{temp_id_scope}:{archive_name}#{}",
                            item.entry_index
                        ));
                        StoredImage {
                            id: img_id,
                            name: Box::from(item.display_name),
                            extension: item.extension,
                            size_bytes: item.uncompressed_bytes,
                            modified_ms: archive_mtime,
                            is_animated_gif: false,
                            gif_checked: item.extension != "gif",
                            dims_checked: false,
                            width: None,
                            height: None,
                            archive_entry_index: Some(item.entry_index),
                        }
                    })
                    .collect();
                let folder_id = hash_prefixed_id("fld", &format!("{temp_id_scope}:{archive_name}"));
                let dir = ScannedDir {
                    folder_id,
                    name: archive_name.clone(),
                    relative_path: archive_name.clone(),
                    dir_modified_ms: archive_mtime,
                    dir_added_at_ms: archive_added,
                    images: Arc::new(arc_imgs),
                };
                (archive_name.clone(), vec![dir], None)
            } else {
                let folder_name = target
                    .root_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Dossier externe")
                    .to_string();
                let root_modified_ms = fs::symlink_metadata(&target.root_dir)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .and_then(|d| u64::try_from(d.as_millis()).ok())
                    .unwrap_or(0);

                if target.target_image_name.is_some() {
                    // Single image opened from Explorer: scan ONLY direct images in the
                    // parent directory without recursing into subfolders or inspecting archives.
                    let flat_dir = scan_single_dir_flat_images_only(
                        &temp_id_scope,
                        &target.root_dir,
                        root_modified_ms,
                    );
                    (folder_name, vec![flat_dir], Some(target.root_dir.clone()))
                } else {
                    // Full parallel recursive scan so external folders with >30 subfolders
                    // are never truncated (SHI-96).
                    let empty_dir_cache = HashMap::new();
                    let empty_images = HashMap::new();
                    let discovered = AtomicUsize::new(1);
                    let scanned = AtomicUsize::new(0);
                    let changed_counter = AtomicUsize::new(0);
                    let noop = |_: ScanProgressEvent| {};
                    let scan_ctx = RecursiveScanCtx {
                        library_id: &temp_id_scope,
                        library_name: &folder_name,
                        prev_dir_cache: &empty_dir_cache,
                        prev_images_by_folder: &empty_images,
                        discovered_counter: &discovered,
                        scanned_counter: &scanned,
                        any_content_changed: &changed_counter,
                        on_progress: &noop,
                    };
                    let dirs = scan_dir_recursive_par(
                        &scan_ctx,
                        &target.root_dir,
                        String::new(),
                        root_modified_ms,
                        0,
                    );
                    (folder_name, dirs, Some(target.root_dir.clone()))
                }
            };

        let display_root = target.root_dir.to_string_lossy().into_owned();
        let stored = StoredLibrary {
            id: TEMP_SESSION_LIBRARY_ID.to_string(),
            name: display_name.clone(),
            canonical_root: target.root_dir.clone(),
            display_root,
            added_at_ms: now_epoch_ms(),
        };

        let prepared = prepare_scanned_library_state(&stored, scanned_dirs, true);
        let committed = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            commit_prepared_library_state(prepared, &mut guard)
        };
        drop(committed.old_images);
        *self
            .temp_session_root
            .write()
            .expect("temp session lock poisoned") = promotable_root;

        let desired_rel = target.target_archive_name.as_deref().unwrap_or("");
        let (folder_id, page_index, _) = self
            .find_folder_and_page(
                TEMP_SESSION_LIBRARY_ID,
                desired_rel,
                target.target_image_name.as_deref(),
            )
            .ok_or_else(|| "unable to index external target folder".to_string())?;

        Ok(ExternalOpenEvent {
            library_id: TEMP_SESSION_LIBRARY_ID.to_string(),
            folder_id,
            page_index,
            is_temporary: true,
            display_name,
        })
    }

    fn find_folder_and_page(
        &self,
        library_id: &str,
        desired_rel: &str,
        target_image_name: Option<&str>,
    ) -> Option<(String, Option<usize>, String)> {
        let guard = self.state.read().expect("catalog state poisoned");
        let folders = guard.folders_by_library.get(library_id)?;
        let folder = folders
            .iter()
            .find(|f| f.relative_path == desired_rel)
            .or_else(|| {
                if library_id == TEMP_SESSION_LIBRARY_ID {
                    folders.first()
                } else {
                    None
                }
            })?;
        let page_index = target_image_name.and_then(|img_name| {
            let needle = img_name.to_ascii_lowercase();
            guard
                .images_by_folder
                .get(&folder.id)?
                .iter()
                .position(|img| img.name.to_ascii_lowercase() == needle)
        });
        Some((folder.id.clone(), page_index, folder.name.clone()))
    }

    /// Clears the ephemeral temporary session (if any) from in-memory catalog state.
    pub fn dismiss_temporary_session(&self) {
        *self
            .temp_session_root
            .write()
            .expect("temp session lock poisoned") = None;
        let mut guard = self.state.write().expect("catalog state poisoned");
        if let Some(folders) = guard.folders_by_library.remove(TEMP_SESSION_LIBRARY_ID) {
            for folder in folders.iter() {
                guard.folder_disk_meta.remove(&folder.id);
                if let Some(images) = guard.images_by_folder.remove(&folder.id) {
                    for img in images.iter() {
                        guard.images_by_id.remove(&img.id);
                    }
                }
            }
        }
        guard.summaries.remove(TEMP_SESSION_LIBRARY_ID);
        guard.dir_cache_by_library.remove(TEMP_SESSION_LIBRARY_ID);
    }

    /// Promotes the active temporary session root into a permanent registered library.
    ///
    /// # Errors
    ///
    /// Returns an error if the directory cannot be registered or overlaps an existing library.
    pub fn promote_temporary_session(&self) -> Result<Option<LibraryScanSummary>, String> {
        let root = {
            self.temp_session_root
                .read()
                .expect("temp session lock poisoned")
                .clone()
        };
        let Some(root_path) = root else {
            return Ok(None);
        };
        self.dismiss_temporary_session();
        let summary = self.register_and_scan_root(&root_path)?;
        Ok(Some(summary))
    }

    /// Lists all indexed images in a specific folder in natural sort order,
    /// lazily reading header-only dimensions (`width`/`height`) and exact GIF
    /// animation flags in parallel on first folder open and caching them in memory.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is unknown.
    pub fn list_folder_images(&self, folder_id: &str) -> Result<Vec<ImageEntry>, String> {
        self.list_folder_images_with_progress(folder_id, |_| {})
    }

    /// Returns the in-memory image list for `folder_id` immediately without doing any disk I/O,
    /// along with a boolean indicating whether background dimension/GIF inspection is needed (SHI-131).
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is unknown.
    pub fn list_folder_images_snapshot(
        &self,
        folder_id: &str,
    ) -> Result<(Vec<ImageEntry>, bool), String> {
        let guard = self.state.read().expect("catalog state poisoned");
        let images = guard
            .images_by_folder
            .get(folder_id)
            .ok_or_else(|| "unknown folder identifier".to_string())?;
        let has_disk_meta = guard.folder_disk_meta.contains_key(folder_id);
        let needs_enrichment = has_disk_meta
            && images.iter().any(|img| {
                if img.archive_entry_index.is_some() {
                    return false;
                }
                let needs_dims = !img.dims_checked && (img.width.is_none() || img.height.is_none());
                let needs_gif = img.extension == "gif" && !img.gif_checked;
                needs_dims || needs_gif
            });
        let entries = images.iter().map(StoredImage::to_image_entry).collect();
        Ok((entries, needs_enrichment))
    }

    /// Inspects missing image dimensions and animated GIF flags in background batches
    /// (first 40 visible images first, then chunks of 128), cancelling automatically if
    /// another folder is opened before completion (SHI-131). Unreadable files are marked
    /// `dims_checked = true` so they are never re-read on subsequent opens.
    pub fn enrich_folder_images_in_background<F>(&self, folder_id: &str, on_batch: F)
    where
        F: Fn(FolderImagesUpdatedEvent) + Sync,
    {
        let my_gen = self.enrich_generation.fetch_add(1, Ordering::Relaxed) + 1;
        let work_items: Vec<LazyImageWork> = {
            let guard = self.state.read().expect("catalog state poisoned");
            let Some(images) = guard.images_by_folder.get(folder_id) else {
                return;
            };
            let Some(meta) = guard.folder_disk_meta.get(folder_id) else {
                return;
            };
            images
                .iter()
                .filter_map(|img| {
                    if img.archive_entry_index.is_some() {
                        return None;
                    }
                    let needs_dims =
                        !img.dims_checked && (img.width.is_none() || img.height.is_none());
                    let needs_gif = img.extension == "gif" && !img.gif_checked;
                    if !needs_dims && !needs_gif {
                        return None;
                    }
                    Some(LazyImageWork {
                        id: img.id.clone(),
                        path: meta.image_absolute_path(&img.name, img.archive_entry_index),
                        library_root: Arc::clone(&meta.library_root),
                        needs_dims,
                        needs_gif,
                    })
                })
                .collect()
        };

        if work_items.is_empty() {
            return;
        }

        let Some(first_item) = work_items.first() else {
            return;
        };
        let parent_dir = first_item.path.parent().map(Path::to_path_buf);
        let dir_chain_ok = parent_dir
            .as_deref()
            .is_some_and(|dir| verify_dir_chain_under_root(dir, &first_item.library_root).is_ok());

        let _prio_guard = crate::cpu_budget::BackgroundThreadPriorityGuard::enter(
            crate::cpu_budget::WorkerPriority::BelowNormal,
        );

        let mut offset = 0usize;
        let mut any_dirty_lib: Option<String> = None;
        while offset < work_items.len() {
            if self.enrich_generation.load(Ordering::Relaxed) != my_gen {
                break;
            }
            let chunk_size = if offset == 0 { 40 } else { 128 };
            let end = (offset + chunk_size).min(work_items.len());
            let slice = &work_items[offset..end];
            offset = end;

            struct EnrichResult {
                id: CompactImageId,
                checked_dims: bool,
                dims: Option<(u32, u32)>,
                is_animated_gif: Option<bool>,
            }

            let results: Vec<EnrichResult> = slice
                .par_iter()
                .map(|item| {
                    let ok_regular = if dir_chain_ok {
                        parent_dir.as_deref().is_some_and(|dir| {
                            verify_regular_file_in_verified_dir(&item.path, dir).is_ok()
                        })
                    } else {
                        verify_regular_file_under_root(&item.path, &item.library_root).is_ok()
                    };
                    if !ok_regular {
                        return EnrichResult {
                            id: item.id.clone(),
                            checked_dims: item.needs_dims,
                            dims: None,
                            is_animated_gif: None,
                        };
                    }
                    let dims = if item.needs_dims {
                        safe_image_dimensions(&item.path)
                    } else {
                        None
                    };
                    let is_animated_gif = if item.needs_gif {
                        Some(detect_animated_gif(&item.path))
                    } else {
                        None
                    };
                    EnrichResult {
                        id: item.id.clone(),
                        checked_dims: item.needs_dims,
                        dims,
                        is_animated_gif,
                    }
                })
                .collect();

            if self.enrich_generation.load(Ordering::Relaxed) != my_gen {
                break;
            }

            let mut by_id: HashMap<CompactImageId, EnrichResult> =
                HashMap::with_capacity(results.len());
            let mut patches: Vec<ImageMetadataPatch> = Vec::new();
            for res in results {
                if res.dims.is_some() || res.is_animated_gif.is_some() {
                    patches.push(ImageMetadataPatch {
                        id: res.id.to_string_id(),
                        width: res.dims.map(|(w, _)| w),
                        height: res.dims.map(|(_, h)| h),
                        is_animated_gif: res.is_animated_gif,
                    });
                }
                by_id.insert(res.id.clone(), res);
            }

            {
                let mut guard = self.state.write().expect("catalog state poisoned");
                let mut updated_persisted = false;
                if let Some(entries_arc) = guard.images_by_folder.get_mut(folder_id) {
                    let entries = Arc::make_mut(entries_arc);
                    for entry in entries.iter_mut() {
                        if let Some(res) = by_id.get(&entry.id) {
                            if res.checked_dims {
                                entry.dims_checked = true;
                            }
                            if let Some((w, h)) = res.dims {
                                entry.width = Some(w);
                                entry.height = Some(h);
                                updated_persisted = true;
                            }
                            if let Some(anim) = res.is_animated_gif {
                                entry.is_animated_gif = anim;
                                entry.gif_checked = true;
                                updated_persisted = true;
                            }
                        }
                    }
                }
                if updated_persisted && any_dirty_lib.is_none() {
                    any_dirty_lib = guard
                        .folder_disk_meta
                        .get(folder_id)
                        .map(|m| m.library_id.to_string());
                }
            }

            if !patches.is_empty() {
                on_batch(FolderImagesUpdatedEvent {
                    folder_id: folder_id.to_string(),
                    updates: patches,
                });
            }
        }

        if let Some(lib_id) = any_dirty_lib {
            self.mark_library_index_dirty(&lib_id);
        }
    }

    /// Lists all images in `folder_id`, lazily inspecting dimensions/GIF flags and invoking
    /// `on_progress` in throttled batches so the frontend can display `loaded / total` progress
    /// on large folders without flooding IPC (SHI-76).
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is unknown.
    pub fn list_folder_images_with_progress<F>(
        &self,
        folder_id: &str,
        on_progress: F,
    ) -> Result<Vec<ImageEntry>, String>
    where
        F: Fn(FolderLoadProgressEvent) + Sync,
    {
        let (total_images, work_items): (usize, Vec<LazyImageWork>) = {
            let guard = self.state.read().expect("catalog state poisoned");
            let images = guard
                .images_by_folder
                .get(folder_id)
                .ok_or_else(|| "unknown folder identifier".to_string())?;
            let disk_meta = guard.folder_disk_meta.get(folder_id);
            let total = images.len();

            let work = match disk_meta {
                Some(meta) => images
                    .iter()
                    .filter(|img| {
                        if img.archive_entry_index.is_some() {
                            return false;
                        }
                        let needs_dims =
                            !img.dims_checked && (img.width.is_none() || img.height.is_none());
                        let needs_gif = img.extension == "gif" && !img.gif_checked;
                        needs_dims || needs_gif
                    })
                    .map(|img| {
                        let needs_dims =
                            !img.dims_checked && (img.width.is_none() || img.height.is_none());
                        let needs_gif = img.extension == "gif" && !img.gif_checked;
                        LazyImageWork {
                            id: img.id.clone(),
                            path: meta.image_absolute_path(&img.name, img.archive_entry_index),
                            library_root: Arc::clone(&meta.library_root),
                            needs_dims,
                            needs_gif,
                        }
                    })
                    .collect(),
                None => Vec::new(),
            };
            (total, work)
        };

        if !work_items.is_empty() {
            let already_ready = total_images.saturating_sub(work_items.len());
            let total_work = work_items.len();
            let emit_step = (total_work / 25).max(8);
            let completed = AtomicUsize::new(0);

            if total_images > 0 {
                on_progress(FolderLoadProgressEvent {
                    folder_id: folder_id.to_string(),
                    loaded: already_ready,
                    total: total_images,
                });
            }

            let _prio_guard = crate::cpu_budget::BackgroundThreadPriorityGuard::enter(
                crate::cpu_budget::WorkerPriority::BelowNormal,
            );
            let updates: HashMap<CompactImageId, LazyImageUpdate> = work_items
                .par_iter()
                .filter_map(|item| {
                    let result = (|| {
                        verify_regular_file_under_root(&item.path, &item.library_root).ok()?;
                        let dims = if item.needs_dims {
                            safe_image_dimensions(&item.path)
                        } else {
                            None
                        };
                        let is_animated_gif = if item.needs_gif {
                            Some(detect_animated_gif(&item.path))
                        } else {
                            None
                        };
                        if dims.is_none() && is_animated_gif.is_none() {
                            return None;
                        }
                        Some((
                            item.id.clone(),
                            LazyImageUpdate {
                                dims,
                                is_animated_gif,
                            },
                        ))
                    })();

                    let done = completed.fetch_add(1, Ordering::Relaxed) + 1;
                    if done.is_multiple_of(emit_step) || done == total_work {
                        on_progress(FolderLoadProgressEvent {
                            folder_id: folder_id.to_string(),
                            loaded: (already_ready + done).min(total_images),
                            total: total_images,
                        });
                    }
                    result
                })
                .collect();

            if !updates.is_empty() {
                let dirty_library_id = {
                    let mut guard = self.state.write().expect("catalog state poisoned");
                    let mut updated_any = false;
                    if let Some(entries_arc) = guard.images_by_folder.get_mut(folder_id) {
                        let entries = Arc::make_mut(entries_arc);
                        for entry in entries.iter_mut() {
                            if let Some(update) = updates.get(&entry.id) {
                                if let Some((w, h)) = update.dims {
                                    entry.width = Some(w);
                                    entry.height = Some(h);
                                    entry.dims_checked = true;
                                    updated_any = true;
                                }
                                if let Some(is_anim) = update.is_animated_gif {
                                    entry.is_animated_gif = is_anim;
                                    entry.gif_checked = true;
                                    updated_any = true;
                                }
                            }
                        }
                    }
                    if updated_any {
                        guard
                            .folder_disk_meta
                            .get(folder_id)
                            .map(|meta| meta.library_id.to_string())
                    } else {
                        None
                    }
                };
                if let Some(lib_id) = dirty_library_id {
                    self.mark_library_index_dirty(&lib_id);
                }
            }
        }

        let images_arc = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .images_by_folder
                .get(folder_id)
                .cloned()
                .ok_or_else(|| "unknown folder identifier".to_string())?
        };
        Ok(images_arc.iter().map(StoredImage::to_image_entry).collect())
    }

    /// Reads optional `ComicInfo.xml` metadata if `folder_id` is a verified archive folder.
    #[must_use]
    pub fn get_folder_comic_info(&self, folder_id: &str) -> Option<ComicInfo> {
        let (archive_path, library_root) = {
            let guard = self.state.read().expect("catalog state poisoned");
            let meta = guard.folder_disk_meta.get(folder_id)?;
            let abs = dir_abs_path(&meta.library_root, &meta.relative_path);
            let ext = abs.extension().and_then(|e| e.to_str())?;
            if !is_supported_archive_extension(ext) {
                return None;
            }
            (abs, Arc::clone(&meta.library_root))
        };
        verify_regular_file_under_root(&archive_path, &library_root).ok()?;
        read_comic_info_from_archive(&archive_path)
    }

    /// Detects duplicate readable folders and archives (same image content under different names
    /// or folder vs. CBZ/CB7). Uses a fast pre-filter on `(image_count, sorted_image_sizes)` under
    /// a short read lock, then verifies exact SHA-256 content hashes off-lock.
    #[must_use]
    pub fn find_duplicate_folders(&self, library_id: Option<&str>) -> Vec<DuplicateGroup> {
        struct Candidate {
            item: DuplicateItem,
            disk_meta: FolderDiskMeta,
            images: Arc<Vec<StoredImage>>,
        }

        let buckets: Vec<Vec<Candidate>> = {
            let guard = self.state.read().expect("catalog state poisoned");
            let lib_names: HashMap<&str, &str> = guard
                .libraries
                .iter()
                .map(|l| (l.id.as_str(), l.name.as_str()))
                .collect();

            let mut pre_buckets: HashMap<(usize, Vec<u64>), Vec<Candidate>> = HashMap::new();
            for (lib_id, folders) in &guard.folders_by_library {
                if let Some(filter_id) = library_id
                    && lib_id != filter_id
                {
                    continue;
                }
                if lib_id == TEMP_SESSION_LIBRARY_ID {
                    continue;
                }
                let lib_name = lib_names
                    .get(lib_id.as_str())
                    .copied()
                    .unwrap_or("Bibliothèque");
                for folder in folders.iter() {
                    if folder.parent_id.is_none() || folder.image_count == 0 {
                        continue;
                    }
                    let Some(images) = guard.images_by_folder.get(&folder.id) else {
                        continue;
                    };
                    let Some(disk_meta) = guard.folder_disk_meta.get(&folder.id) else {
                        continue;
                    };
                    if images.is_empty() {
                        continue;
                    }
                    let mut sorted_sizes: Vec<u64> = images.iter().map(|i| i.size_bytes).collect();
                    sorted_sizes.sort_unstable();
                    let is_archive = images[0].archive_entry_index.is_some();
                    let total_bytes: u64 = images
                        .iter()
                        .fold(0u64, |acc, img| acc.saturating_add(img.size_bytes));
                    let candidate = Candidate {
                        item: DuplicateItem {
                            folder_id: folder.id.clone(),
                            library_id: lib_id.clone(),
                            library_name: lib_name.to_string(),
                            name: folder.name.clone(),
                            relative_path: folder.relative_path.clone(),
                            image_count: images.len(),
                            total_bytes,
                            is_archive,
                            cover_image_id: folder.cover_image_id.clone(),
                        },
                        disk_meta: disk_meta.clone(),
                        images: Arc::clone(images),
                    };
                    pre_buckets
                        .entry((images.len(), sorted_sizes))
                        .or_default()
                        .push(candidate);
                }
            }
            pre_buckets
                .into_values()
                .filter(|group| group.len() >= 2)
                .collect()
        };

        let mut by_content_hash: HashMap<String, Vec<DuplicateItem>> = HashMap::new();
        for bucket in buckets {
            for mut candidate in bucket {
                let Some(content_hash) =
                    compute_candidate_content_hash(&candidate.disk_meta, &candidate.images)
                else {
                    continue;
                };
                if candidate.item.is_archive {
                    let archive_path = dir_abs_path(
                        &candidate.disk_meta.library_root,
                        &candidate.disk_meta.relative_path,
                    );
                    if let Ok(meta) = fs::metadata(&archive_path) {
                        candidate.item.total_bytes = meta.len();
                    }
                }
                by_content_hash
                    .entry(content_hash)
                    .or_default()
                    .push(candidate.item);
            }
        }

        let mut groups: Vec<DuplicateGroup> = by_content_hash
            .into_iter()
            .filter(|(_, items)| items.len() >= 2)
            .map(|(content_hash, mut items)| {
                items.sort_by(|a, b| {
                    a.library_name
                        .cmp(&b.library_name)
                        .then_with(|| a.relative_path.cmp(&b.relative_path))
                });
                let image_count = items[0].image_count;
                let total_bytes = items.iter().map(|i| i.total_bytes).max().unwrap_or(0);
                DuplicateGroup {
                    content_hash,
                    image_count,
                    total_bytes,
                    items,
                }
            })
            .collect();

        groups.sort_by(|a, b| {
            b.total_bytes
                .cmp(&a.total_bytes)
                .then_with(|| b.image_count.cmp(&a.image_count))
                .then_with(|| a.content_hash.cmp(&b.content_hash))
        });
        groups
    }

    /// Compresses a readable non-archive folder into a `.cbz` archive placed inside a directory
    /// selected via the native folder picker (zero IPC paths). Preserves natural page order,
    /// rescans the target library if the destination lies inside one, and clones reading
    /// progress/tags onto the newly indexed archive.
    ///
    /// # Errors
    ///
    /// Returns an error if the folder is an archive, has no images, or I/O fails.
    pub fn convert_folder_to_cbz_via_dialog(
        &self,
        source_folder_id: &str,
    ) -> Result<Option<FolderOpResult>, String> {
        let (src_lib_id, src_root, src_abs, src_rel, images_to_pack) = {
            let guard = self.state.read().expect("catalog state poisoned");
            let meta = guard
                .folder_disk_meta
                .get(source_folder_id)
                .ok_or_else(|| "folder not found".to_string())?;
            if meta.relative_path.is_empty() {
                return Err("cannot convert the root folder of a library".to_string());
            }
            let abs = dir_abs_path(&meta.library_root, &meta.relative_path);
            let images = guard
                .images_by_folder
                .get(source_folder_id)
                .ok_or_else(|| "folder contains no images".to_string())?;
            if images.is_empty() {
                return Err("folder contains no images".to_string());
            }
            if images[0].archive_entry_index.is_some() {
                return Err("source is already an archive".to_string());
            }
            let list: Vec<(String, PathBuf)> = images
                .iter()
                .map(|img| {
                    (
                        img.name.to_string(),
                        meta.image_absolute_path(&img.name, None),
                    )
                })
                .collect();
            (
                meta.library_id.to_string(),
                Arc::clone(&meta.library_root),
                abs,
                meta.relative_path.to_string(),
                list,
            )
        };
        let _ = src_rel;
        verify_regular_dir_under_root(&src_abs, &src_root)?;

        let Some(chosen_parent) = self.picker.pick_folder() else {
            return Ok(None);
        };
        let dst_meta = fs::symlink_metadata(&chosen_parent)
            .map_err(|_| "selected destination folder does not exist".to_string())?;
        if dst_meta.file_type().is_symlink() || !dst_meta.is_dir() {
            return Err("selected destination must be a real directory".to_string());
        }
        let canonical_dst_parent = fs::canonicalize(&chosen_parent)
            .map_err(|e| format!("failed to canonicalize destination folder: {e}"))?;

        let stem = src_abs
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "invalid source folder name".to_string())?;

        let mut candidate = canonical_dst_parent.join(format!("{stem}.cbz"));
        let mut suffix = 2u32;
        while candidate.exists() {
            candidate = canonical_dst_parent.join(format!("{stem} ({suffix}).cbz"));
            suffix = suffix.saturating_add(1);
        }

        let files_copied = compress_images_to_cbz(&images_to_pack, &candidate)?;
        let new_name = candidate
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("archive.cbz")
            .to_string();

        let target_lib_id = self.find_library_containing_path(&canonical_dst_parent);
        let mut affected = Vec::new();
        let mut new_folder_id = None;
        if let Some(lib_id) = target_lib_id {
            let _ = self.rescan_library(&lib_id);
            affected.push(lib_id.clone());
            if let Some(found_id) = self.find_folder_id_by_abs_path(&lib_id, &candidate) {
                if let Some(store) = &self.metadata_store {
                    store.clone_folder_metadata(source_folder_id, &found_id);
                }
                new_folder_id = Some(found_id);
            }
        } else {
            affected.push(src_lib_id);
        }

        Ok(Some(FolderOpResult {
            operation: "convert_cbz".to_string(),
            source_folder_id: new_folder_id.unwrap_or_else(|| source_folder_id.to_string()),
            affected_library_ids: affected,
            files_processed: files_copied,
            skipped: false,
            final_name: new_name,
        }))
    }

    /// Extracts an indexed archive folder (`.cbz`/`.zip`/`.cb7`/`.7z`) into a subfolder inside
    /// a directory chosen via the native folder picker (zero IPC paths). Enforces Zip-Slip and
    /// archive size guards, rescans the target library if inside one, and clones reading
    /// progress/tags onto the extracted folder.
    ///
    /// # Errors
    ///
    /// Returns an error if the source is not an archive, destination is invalid, or extraction fails.
    pub fn extract_archive_folder_via_dialog(
        &self,
        source_folder_id: &str,
    ) -> Result<Option<FolderOpResult>, String> {
        let (src_lib_id, src_root, archive_abs) = {
            let guard = self.state.read().expect("catalog state poisoned");
            let meta = guard
                .folder_disk_meta
                .get(source_folder_id)
                .ok_or_else(|| "archive folder not found".to_string())?;
            if meta.relative_path.is_empty() {
                return Err("cannot extract the root folder of a library".to_string());
            }
            let abs = dir_abs_path(&meta.library_root, &meta.relative_path);
            let ext = abs
                .extension()
                .and_then(|e| e.to_str())
                .ok_or_else(|| "source is not a supported archive".to_string())?;
            if !is_supported_archive_extension(ext) {
                return Err("source is not a supported archive".to_string());
            }
            (
                meta.library_id.to_string(),
                Arc::clone(&meta.library_root),
                abs,
            )
        };
        verify_regular_file_under_root(&archive_abs, &src_root)
            .map_err(|_| "archive path is outside library root or invalid".to_string())?;

        let Some(chosen_parent) = self.picker.pick_folder() else {
            return Ok(None);
        };
        let dst_meta = fs::symlink_metadata(&chosen_parent)
            .map_err(|_| "selected destination folder does not exist".to_string())?;
        if dst_meta.file_type().is_symlink() || !dst_meta.is_dir() {
            return Err("selected destination must be a real directory".to_string());
        }
        let canonical_dst_parent = fs::canonicalize(&chosen_parent)
            .map_err(|e| format!("failed to canonicalize destination folder: {e}"))?;

        let stem = archive_abs
            .file_stem()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "invalid archive filename".to_string())?;

        let mut dest_dir = canonical_dst_parent.join(stem);
        let mut suffix = 2u32;
        while dest_dir.exists() {
            dest_dir = canonical_dst_parent.join(format!("{stem} ({suffix})"));
            suffix = suffix.saturating_add(1);
        }

        let files_copied = extract_archive_to_dir(&archive_abs, &dest_dir)?;
        let new_name = dest_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(stem)
            .to_string();

        let target_lib_id = self.find_library_containing_path(&canonical_dst_parent);
        let mut affected = Vec::new();
        let mut new_folder_id = None;
        if let Some(lib_id) = target_lib_id {
            let _ = self.rescan_library(&lib_id);
            affected.push(lib_id.clone());
            if let Some(found_id) = self.find_folder_id_by_abs_path(&lib_id, &dest_dir) {
                if let Some(store) = &self.metadata_store {
                    store.clone_folder_metadata(source_folder_id, &found_id);
                }
                new_folder_id = Some(found_id);
            }
        } else {
            affected.push(src_lib_id);
        }

        Ok(Some(FolderOpResult {
            operation: "extract_archive".to_string(),
            source_folder_id: new_folder_id.unwrap_or_else(|| source_folder_id.to_string()),
            affected_library_ids: affected,
            files_processed: files_copied,
            skipped: false,
            final_name: new_name,
        }))
    }

    fn find_library_containing_path(&self, canonical_path: &Path) -> Option<String> {
        let guard = self.state.read().expect("catalog state poisoned");
        guard
            .libraries
            .iter()
            .find(|lib| {
                lib.id != TEMP_SESSION_LIBRARY_ID && canonical_path.starts_with(&lib.canonical_root)
            })
            .map(|lib| lib.id.clone())
    }

    fn find_folder_id_by_abs_path(&self, library_id: &str, target_abs: &Path) -> Option<String> {
        let canonical_target = fs::canonicalize(target_abs).ok()?;
        let guard = self.state.read().expect("catalog state poisoned");
        let folders = guard.folders_by_library.get(library_id)?;
        for folder in folders.iter() {
            if let Some(meta) = guard.folder_disk_meta.get(&folder.id) {
                let abs = dir_abs_path(&meta.library_root, &meta.relative_path);
                if let Ok(canon) = fs::canonicalize(&abs)
                    && canon == canonical_target
                {
                    return Some(folder.id.clone());
                }
            }
        }
        None
    }

    /// Lazily inspects a single GIF image (e.g. during thumbnail generation) and memoizes
    /// the animation flag in the in-memory index.
    /// Records decoded image dimensions `(width, height)` into the in-memory index
    /// (typically for archive entries whose dimensions are discovered on first read) and
    /// schedules a coalesced index save (SHI-146).
    pub fn record_image_dimensions(&self, image_id: &str, width: u32, height: u32) {
        if width == 0 || height == 0 {
            return;
        }
        let compact_id = CompactImageId::from_str_id(image_id);
        let dirty_library_id = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            let Some(loc) = guard.images_by_id.get(&compact_id).cloned() else {
                return;
            };
            let mut updated = false;
            if let Some(entries_arc) = guard.images_by_folder.get_mut(loc.folder_id.as_ref()) {
                if let Some(existing) = entries_arc.get(loc.index)
                    && existing.width == Some(width)
                    && existing.height == Some(height)
                    && existing.dims_checked
                {
                    return;
                }
                let entries = Arc::make_mut(entries_arc);
                if let Some(entry) = entries.get_mut(loc.index)
                    && entry.id == compact_id
                {
                    entry.width = Some(width);
                    entry.height = Some(height);
                    entry.dims_checked = true;
                    updated = true;
                }
            }
            if updated {
                guard
                    .folder_disk_meta
                    .get(loc.folder_id.as_ref())
                    .map(|m| m.library_id.to_string())
            } else {
                None
            }
        };
        if let Some(lib_id) = dirty_library_id {
            self.mark_library_index_dirty(&lib_id);
        }
    }

    pub fn ensure_gif_animated_checked(&self, image_id: &str, absolute_path: &Path) {
        let compact_id = CompactImageId::from_str_id(image_id);
        let locator = {
            let guard = self.state.read().expect("catalog state poisoned");
            let Some(loc) = guard.images_by_id.get(&compact_id) else {
                return;
            };
            let Some(imgs) = guard.images_by_folder.get(loc.folder_id.as_ref()) else {
                return;
            };
            let Some(img) = imgs.get(loc.index) else {
                return;
            };
            if img.extension != "gif" || img.gif_checked {
                return;
            }
            loc.clone()
        };

        let is_anim = detect_animated_gif(absolute_path);

        let dirty_library_id = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            let mut updated_any = false;
            if let Some(entries_arc) = guard.images_by_folder.get_mut(locator.folder_id.as_ref()) {
                let entries = Arc::make_mut(entries_arc);
                if let Some(entry) = entries.get_mut(locator.index)
                    && entry.id == compact_id
                {
                    entry.is_animated_gif = is_anim;
                    entry.gif_checked = true;
                    updated_any = true;
                }
            }
            if updated_any {
                guard
                    .folder_disk_meta
                    .get(locator.folder_id.as_ref())
                    .map(|meta| meta.library_id.to_string())
            } else {
                None
            }
        };
        if let Some(lib_id) = dirty_library_id {
            self.mark_library_index_dirty(&lib_id);
        }
    }

    /// Resolves image metadata purely from the in-memory index without touching the
    /// filesystem. Used as a fast path for cached thumbnails (disk cache hits never need
    /// to walk the source directory chain with `symlink_metadata`).
    ///
    /// # Errors
    ///
    /// Returns `AccessError::NotFound` if `image_id` is not indexed.
    pub fn resolve_cached_image_meta(
        &self,
        image_id: &str,
    ) -> Result<VerifiedImageRecord, AccessError> {
        let compact_id = CompactImageId::from_str_id(image_id);
        let guard = self.state.read().expect("catalog state poisoned");
        let locator = guard
            .images_by_id
            .get(&compact_id)
            .ok_or(AccessError::NotFound)?;
        let folder_id: &str = &locator.folder_id;
        let img = guard
            .images_by_folder
            .get(folder_id)
            .and_then(|imgs| imgs.get(locator.index))
            .ok_or(AccessError::NotFound)?;
        let meta = guard
            .folder_disk_meta
            .get(folder_id)
            .ok_or(AccessError::NotFound)?;
        Ok(VerifiedImageRecord {
            image_id: image_id.to_string(),
            extension: img.extension,
            size_bytes: img.size_bytes,
            modified_ms: img.modified_ms,
            width: img.width,
            height: img.height,
            library_id: Arc::clone(&meta.library_id),
            absolute_path: meta.image_absolute_path(&img.name, img.archive_entry_index),
            library_root: Arc::clone(&meta.library_root),
            archive_entry_index: img.archive_entry_index,
        })
    }

    /// Enforces strict filesystem containment under the library root for an already
    /// resolved record, rejecting symlinks or disappeared files.
    ///
    /// # Errors
    ///
    /// Returns `AccessError::NotFound` or `AccessError::Forbidden`.
    pub fn verify_image_record(&self, record: &VerifiedImageRecord) -> Result<(), AccessError> {
        verify_regular_file_under_root(&record.absolute_path, &record.library_root)
    }

    /// Opens an image file once and verifies containment and regular-file status against its
    /// library root on the open handle to minimize TOCTOU exposure.
    ///
    /// # Errors
    ///
    /// Returns `AccessError::NotFound` if missing or `AccessError::Forbidden` if it escapes root
    /// or traverses a symlink / NTFS junction.
    pub fn open_verified_image_file(
        &self,
        record: &VerifiedImageRecord,
    ) -> Result<fs::File, AccessError> {
        verify_regular_file_under_root(&record.absolute_path, &record.library_root)?;
        let file = fs::File::open(&record.absolute_path).map_err(|_| AccessError::NotFound)?;
        let handle_meta = file.metadata().map_err(|_| AccessError::NotFound)?;
        if !handle_meta.is_file() || is_reparse_point(&handle_meta) {
            return Err(AccessError::Forbidden);
        }
        Ok(file)
    }

    /// Resolves an image by identifier and detects uniform white/black margins on a downscaled
    /// copy, caching the result in memory per `(image_id, modified_ms, size_bytes)`.
    ///
    /// # Errors
    ///
    /// Returns an error string if the image is unknown, inaccessible, or fails decoding.
    pub fn detect_image_margins(&self, image_id: &str) -> Result<MarginCropRect, String> {
        let record = self
            .resolve_verified_image(image_id)
            .map_err(|_| "image not found or access denied".to_string())?;
        let cache_key = format!(
            "{}:{}:{}",
            record.image_id, record.modified_ms, record.size_bytes
        );
        if let Some(hit) = self
            .margin_cache
            .read()
            .expect("margin cache poisoned")
            .get(&cache_key)
            .copied()
        {
            return Ok(hit);
        }
        let estimated_bytes = ThumbnailQueue::estimate_decode_memory(record.size_bytes);
        let cancel = CancellationToken::new();
        let queue_key = format!("margin:{cache_key}");
        let encoded_rect =
            self.thumb_queue
                .run_deduplicated(&queue_key, estimated_bytes, &cancel, || {
                    let rect = if let Some(entry_idx) = record.archive_entry_index {
                        let bytes = read_archive_entry_bytes(&record.absolute_path, entry_idx)?;
                        detect_margins_from_bytes(&bytes)?
                    } else {
                        detect_margins_from_path(&record.absolute_path)?
                    };
                    let payload = serde_json::to_vec(&rect)
                        .map_err(|e| format!("failed to serialize margin rect: {e}"))?;
                    Ok((payload, "application/json"))
                })?;
        let rect: MarginCropRect = serde_json::from_slice(&encoded_rect.0)
            .map_err(|e| format!("failed to deserialize margin rect: {e}"))?;
        let mut guard = self.margin_cache.write().expect("margin cache poisoned");
        if guard.len() > 2_000 {
            let evict_keys: Vec<String> = guard.keys().take(500).cloned().collect();
            for key in evict_keys {
                guard.remove(&key);
            }
        }
        guard.insert(cache_key, rect);
        Ok(rect)
    }

    /// Resolves an image by identifier and enforces strict containment under its
    /// registered library root, rejecting symlinks or disappeared files.
    ///
    /// # Errors
    ///
    /// Returns `NotFound` or `Forbidden` error variants as strings for the protocol handler.
    pub fn resolve_verified_image(
        &self,
        image_id: &str,
    ) -> Result<VerifiedImageRecord, AccessError> {
        let record = self.resolve_cached_image_meta(image_id)?;
        self.verify_image_record(&record)?;
        Ok(record)
    }

    /// Computes `(old_folder_id, new_folder_id)` relocation pairs for a folder and all of its
    /// indexed descendants when renaming or moving a subtree (SHI-84).
    fn collect_subtree_relocation_pairs(
        &self,
        src_lib_id: &str,
        src_rel: &str,
        dst_lib_id: &str,
        dst_rel: &str,
    ) -> Vec<(String, String)> {
        let prefix = format!("{src_rel}/");
        let guard = self.state.read().expect("catalog state poisoned");
        let mut pairs = Vec::new();
        if let Some(folders) = guard.folders_by_library.get(src_lib_id) {
            for folder in folders.iter() {
                let target_rel = if folder.relative_path == src_rel {
                    Some(dst_rel.to_string())
                } else {
                    folder
                        .relative_path
                        .strip_prefix(&prefix)
                        .map(|suffix| format!("{dst_rel}/{suffix}"))
                };
                if let Some(next_rel) = target_rel {
                    let new_id = hash_prefixed_id("fld", &format!("{dst_lib_id}:{next_rel}"));
                    pairs.push((folder.id.clone(), new_id));
                }
            }
        }
        if pairs.is_empty() {
            let old_id = hash_prefixed_id("fld", &format!("{src_lib_id}:{src_rel}"));
            let new_id = hash_prefixed_id("fld", &format!("{dst_lib_id}:{dst_rel}"));
            pairs.push((old_id, new_id));
        }
        pairs
    }

    fn resolve_folder_location(
        &self,
        folder_id: &str,
    ) -> Result<(String, PathBuf, PathBuf, String), String> {
        let guard = self.state.read().expect("catalog state poisoned");
        let meta = guard
            .folder_disk_meta
            .get(folder_id)
            .ok_or_else(|| "unknown folder identifier".to_string())?;
        if meta.library_id.as_ref() == TEMP_SESSION_LIBRARY_ID {
            return Err("write operations are forbidden in a temporary session".to_string());
        }
        let abs = dir_abs_path(&meta.library_root, &meta.relative_path);
        Ok((
            meta.library_id.to_string(),
            (*meta.library_root).clone(),
            abs,
            meta.relative_path.to_string(),
        ))
    }

    /// Renames a non-root folder inside its library, preserving metadata via `MetadataStore`.
    ///
    /// # Errors
    ///
    /// Returns an error on invalid name, library root target, confinement violation, conflict, or I/O error.
    pub fn rename_folder(&self, folder_id: &str, new_name: &str) -> Result<FolderOpResult, String> {
        let valid_name = validate_folder_name(new_name)?;
        let (lib_id, lib_root, abs_dir, rel_path) = self.resolve_folder_location(folder_id)?;
        if rel_path.is_empty() {
            return Err("cannot rename the root folder of a library".to_string());
        }
        verify_regular_dir_under_root(&abs_dir, &lib_root)?;

        let parent_dir = abs_dir
            .parent()
            .ok_or_else(|| "cannot resolve parent directory".to_string())?;
        let target_dir = parent_dir.join(&valid_name);
        if target_dir == abs_dir {
            return Ok(FolderOpResult {
                operation: "rename".to_string(),
                source_folder_id: folder_id.to_string(),
                affected_library_ids: vec![lib_id],
                files_processed: 0,
                skipped: true,
                final_name: valid_name,
            });
        }
        let is_case_only_rename = abs_dir
            .to_string_lossy()
            .eq_ignore_ascii_case(&target_dir.to_string_lossy());
        if target_dir.exists() && !is_case_only_rename {
            return Err(format!("a folder named '{valid_name}' already exists"));
        }

        let files_count = count_regular_files_no_symlinks(&abs_dir);
        {
            let _warmup_guard = self
                .cache_purge_lock
                .write()
                .expect("cache purge lock poisoned");
            rename_dir_with_retry(&abs_dir, &target_dir)
                .map_err(|e| format!("failed to rename folder: {e}"))?;
        }

        let new_rel = match parent_relative_path(&rel_path) {
            Some(p) if !p.is_empty() => format!("{p}/{valid_name}"),
            _ => valid_name.clone(),
        };
        let new_folder_id = hash_prefixed_id("fld", &format!("{lib_id}:{new_rel}"));
        let relocations =
            self.collect_subtree_relocation_pairs(&lib_id, &rel_path, &lib_id, &new_rel);
        if let Some(ref store) = self.metadata_store {
            store.relocate_folder_ids(&relocations);
        }

        let _ = self.rescan_library(&lib_id);
        Ok(FolderOpResult {
            operation: "rename".to_string(),
            source_folder_id: new_folder_id,
            affected_library_ids: vec![lib_id],
            files_processed: files_count,
            skipped: false,
            final_name: valid_name,
        })
    }

    /// Moves a non-root folder or archive entry (`.cbz`/`.zip`/`.7z`/`.cb7`/`.pdf`) to the OS
    /// recycle bin / trash (never permanent deletion).
    ///
    /// # Errors
    ///
    /// Returns an error if the folder is a library root, fails confinement checks, or cannot be trashed.
    pub fn trash_folder(&self, folder_id: &str) -> Result<FolderOpResult, String> {
        let (lib_id, lib_root, abs_dir, rel_path) = self.resolve_folder_location(folder_id)?;
        if rel_path.is_empty() {
            return Err("cannot delete the root folder of a library".to_string());
        }
        let is_dir = verify_regular_entry_under_root(&abs_dir, &lib_root)?;

        let folder_name = abs_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let files_count = if is_dir {
            count_regular_files_no_symlinks(&abs_dir)
        } else {
            1
        };

        {
            let _warmup_guard = self
                .cache_purge_lock
                .write()
                .expect("cache purge lock poisoned");
            if is_dir {
                self.trash.trash_dir(&abs_dir)?;
            } else {
                self.trash.trash_file(&abs_dir)?;
            }
        }
        let _ = self.rescan_library(&lib_id);

        Ok(FolderOpResult {
            operation: "trash".to_string(),
            source_folder_id: folder_id.to_string(),
            affected_library_ids: vec![lib_id],
            files_processed: files_count,
            skipped: false,
            final_name: folder_name,
        })
    }

    /// Moves one or more indexed regular image files (never archive entries or temporary
    /// session files) to the OS recycle bin / trash, then rescans affected libraries once.
    ///
    /// # Errors
    ///
    /// Returns an error if the list is empty, any image is unknown, belongs to a temporary
    /// session or archive, fails confinement/symlink checks, or cannot be moved to the trash.
    pub fn trash_images(&self, image_ids: &[String]) -> Result<FolderOpResult, String> {
        const MAX_TRASH_IMAGES_BATCH: usize = 5_000;
        if image_ids.is_empty() {
            return Err("no images specified".to_string());
        }
        if image_ids.len() > MAX_TRASH_IMAGES_BATCH {
            return Err(format!(
                "too many images specified (max {MAX_TRASH_IMAGES_BATCH})"
            ));
        }

        let mut unique_ids: Vec<&str> = Vec::with_capacity(image_ids.len());
        let mut seen: HashSet<&str> = HashSet::with_capacity(image_ids.len());
        for id in image_ids {
            if seen.insert(id.as_str()) {
                unique_ids.push(id.as_str());
            }
        }

        let mut targets: Vec<(String, PathBuf, String)> = Vec::with_capacity(unique_ids.len());
        for image_id in &unique_ids {
            let rec = self
                .resolve_verified_image(image_id)
                .map_err(|_| "unknown or inaccessible image identifier".to_string())?;
            if rec.library_id.as_ref() == TEMP_SESSION_LIBRARY_ID {
                return Err("write operations are forbidden in a temporary session".to_string());
            }
            if rec.archive_entry_index.is_some() {
                return Err("cannot delete an individual image inside an archive".to_string());
            }
            let lib_root = {
                let guard = self.state.read().expect("catalog state poisoned");
                guard
                    .libraries
                    .iter()
                    .find(|l| l.id == rec.library_id.as_ref())
                    .map(|l| l.canonical_root.clone())
                    .ok_or_else(|| "unknown library for image".to_string())?
            };
            let is_dir = verify_regular_entry_under_root(&rec.absolute_path, &lib_root)?;
            if is_dir {
                return Err("target path is not a regular image file".to_string());
            }
            let file_name = rec
                .absolute_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            targets.push((rec.library_id.to_string(), rec.absolute_path, file_name));
        }

        let mut trashed_library_ids: Vec<String> = Vec::new();
        let mut trash_error: Option<String> = None;
        {
            let _warmup_guard = self
                .cache_purge_lock
                .write()
                .expect("cache purge lock poisoned");
            for (lib_id, abs_path, _) in &targets {
                match self.trash.trash_file(abs_path) {
                    Ok(()) => {
                        if !trashed_library_ids.contains(lib_id) {
                            trashed_library_ids.push(lib_id.clone());
                        }
                    }
                    Err(err) => {
                        trash_error = Some(err);
                        break;
                    }
                }
            }
        }

        // Always rescan libraries where at least one image was already moved to trash,
        // even if a subsequent image failed mid-batch (SHI-99).
        for lib_id in &trashed_library_ids {
            let _ = self.rescan_library(lib_id);
        }

        if let Some(err) = trash_error {
            return Err(err);
        }

        let affected_library_ids = trashed_library_ids;

        let final_name = if targets.len() == 1 {
            targets[0].2.clone()
        } else {
            format!("{} images", targets.len())
        };

        Ok(FolderOpResult {
            operation: "trash_images".to_string(),
            source_folder_id: unique_ids[0].to_string(),
            affected_library_ids,
            files_processed: targets.len(),
            skipped: false,
            final_name,
        })
    }

    /// Copies or moves an indexed folder into another indexed folder, handling name conflicts,
    /// reporting file progress, and preserving metadata on moves.
    ///
    /// # Errors
    ///
    /// Returns an error on invalid identifiers, self-containment, confinement failure, conflict cancellation, or I/O error.
    pub fn copy_or_move_folder<F>(
        &self,
        source_folder_id: &str,
        target_folder_id: &str,
        mode: FolderOpMode,
        conflict: ConflictPolicy,
        on_progress: F,
    ) -> Result<FolderOpResult, String>
    where
        F: Fn(FolderOpProgressEvent),
    {
        let (src_lib_id, src_root, src_abs, src_rel) =
            self.resolve_folder_location(source_folder_id)?;
        let (dst_lib_id, dst_root, dst_parent_abs, dst_rel) =
            self.resolve_folder_location(target_folder_id)?;

        if mode == FolderOpMode::Move && src_rel.is_empty() {
            return Err("cannot move the root folder of a library".to_string());
        }
        verify_regular_dir_under_root(&src_abs, &src_root)?;
        verify_regular_dir_under_root(&dst_parent_abs, &dst_root)?;

        if dst_parent_abs == src_abs || dst_parent_abs.starts_with(&src_abs) {
            return Err("cannot copy or move a folder into itself or a subfolder".to_string());
        }

        let desired_name = src_abs
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "invalid source folder name".to_string())?
            .to_string();

        let Some((dst_abs, final_name)) =
            resolve_destination_path(&dst_parent_abs, &desired_name, conflict)?
        else {
            return Ok(FolderOpResult {
                operation: if mode == FolderOpMode::Move {
                    "move"
                } else {
                    "copy"
                }
                .to_string(),
                source_folder_id: source_folder_id.to_string(),
                affected_library_ids: Vec::new(),
                files_processed: 0,
                skipped: true,
                final_name: desired_name,
            });
        };

        let op_name = if mode == FolderOpMode::Move {
            "move"
        } else {
            "copy"
        };
        let total_files = count_regular_files_no_symlinks(&src_abs);
        on_progress(FolderOpProgressEvent {
            operation: op_name.to_string(),
            processed_files: 0,
            total_files,
        });

        let processed = match mode {
            FolderOpMode::Copy => {
                let mut count = 0usize;
                copy_dir_recursive_no_symlinks(&src_abs, &dst_abs, &mut count, &|done| {
                    on_progress(FolderOpProgressEvent {
                        operation: op_name.to_string(),
                        processed_files: done,
                        total_files,
                    });
                })?;
                count
            }
            FolderOpMode::Move => {
                move_dir_safe(&src_abs, &dst_abs, self.trash.as_ref(), &|done| {
                    on_progress(FolderOpProgressEvent {
                        operation: op_name.to_string(),
                        processed_files: done,
                        total_files,
                    });
                })?
            }
        };

        if mode == FolderOpMode::Move {
            let new_rel = if dst_rel.is_empty() {
                final_name.clone()
            } else {
                format!("{dst_rel}/{final_name}")
            };
            let relocations =
                self.collect_subtree_relocation_pairs(&src_lib_id, &src_rel, &dst_lib_id, &new_rel);
            if let Some(ref store) = self.metadata_store {
                store.relocate_folder_ids(&relocations);
            }
        }

        let mut affected = vec![dst_lib_id.clone()];
        let _ = self.rescan_library(&dst_lib_id);
        if mode == FolderOpMode::Move && src_lib_id != dst_lib_id {
            let _ = self.rescan_library(&src_lib_id);
            affected.push(src_lib_id);
        }

        Ok(FolderOpResult {
            operation: op_name.to_string(),
            source_folder_id: source_folder_id.to_string(),
            affected_library_ids: affected,
            files_processed: processed,
            skipped: false,
            final_name,
        })
    }

    /// Copies or moves an indexed folder into an external folder chosen via the native Rust
    /// folder picker dialog (so the frontend never sends arbitrary filesystem paths).
    ///
    /// # Errors
    ///
    /// Returns an error if the chosen destination is invalid, inside the source, or I/O fails.
    pub fn export_folder_via_dialog<F>(
        &self,
        source_folder_id: &str,
        mode: FolderOpMode,
        conflict: ConflictPolicy,
        on_progress: F,
    ) -> Result<Option<FolderOpResult>, String>
    where
        F: Fn(FolderOpProgressEvent),
    {
        let (src_lib_id, src_root, src_abs, src_rel) =
            self.resolve_folder_location(source_folder_id)?;
        if mode == FolderOpMode::Move && src_rel.is_empty() {
            return Err("cannot move the root folder of a library".to_string());
        }
        verify_regular_dir_under_root(&src_abs, &src_root)?;

        let Some(chosen_parent) = self.picker.pick_folder() else {
            return Ok(None);
        };
        let dst_meta = fs::symlink_metadata(&chosen_parent)
            .map_err(|_| "selected destination folder does not exist".to_string())?;
        if dst_meta.file_type().is_symlink() || !dst_meta.is_dir() {
            return Err("selected destination must be a real directory".to_string());
        }
        let canonical_dst_parent = fs::canonicalize(&chosen_parent)
            .map_err(|e| format!("failed to canonicalize destination folder: {e}"))?;
        if canonical_dst_parent == src_abs || canonical_dst_parent.starts_with(&src_abs) {
            return Err("cannot export a folder into itself or a subfolder".to_string());
        }

        let desired_name = src_abs
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "invalid source folder name".to_string())?
            .to_string();

        let Some((dst_abs, final_name)) =
            resolve_destination_path(&canonical_dst_parent, &desired_name, conflict)?
        else {
            return Ok(Some(FolderOpResult {
                operation: "export".to_string(),
                source_folder_id: source_folder_id.to_string(),
                affected_library_ids: Vec::new(),
                files_processed: 0,
                skipped: true,
                final_name: desired_name,
            }));
        };

        let op_name = if mode == FolderOpMode::Move {
            "move"
        } else {
            "copy"
        };
        let total_files = count_regular_files_no_symlinks(&src_abs);
        let processed = match mode {
            FolderOpMode::Copy => {
                let mut count = 0usize;
                copy_dir_recursive_no_symlinks(&src_abs, &dst_abs, &mut count, &|done| {
                    on_progress(FolderOpProgressEvent {
                        operation: op_name.to_string(),
                        processed_files: done,
                        total_files,
                    });
                })?;
                count
            }
            FolderOpMode::Move => {
                move_dir_safe(&src_abs, &dst_abs, self.trash.as_ref(), &|done| {
                    on_progress(FolderOpProgressEvent {
                        operation: op_name.to_string(),
                        processed_files: done,
                        total_files,
                    });
                })?
            }
        };

        let mut affected = Vec::new();
        if mode == FolderOpMode::Move {
            let _ = self.rescan_library(&src_lib_id);
            affected.push(src_lib_id);
        }

        Ok(Some(FolderOpResult {
            operation: op_name.to_string(),
            source_folder_id: source_folder_id.to_string(),
            affected_library_ids: affected,
            files_processed: processed,
            skipped: false,
            final_name,
        }))
    }

    fn register_and_scan_root(&self, chosen_root: &Path) -> Result<LibraryScanSummary, String> {
        let added_at_ms = now_epoch_ms();
        let stored = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            let stored = validate_online_library_root(chosen_root, &guard.libraries, added_at_ms)?;
            guard.libraries.push(stored.clone());
            save_stored_libraries_atomic(
                &self.data_dir.join(LIBRARIES_FILE_NAME),
                &guard.libraries,
            )?;
            stored
        };

        let (summary, _changed) = self.scan_stored_library_with_progress(&stored, true, &|_| {})?;
        Ok(summary)
    }

    fn scan_stored_library_with_progress<F>(
        &self,
        stored: &StoredLibrary,
        warm_thumbnails: bool,
        on_progress: &F,
    ) -> Result<(LibraryScanSummary, bool), String>
    where
        F: Fn(ScanProgressEvent) + Send + Sync,
    {
        // Serialize concurrent scans for the same library so an older scan can never
        // overwrite a newer state (SHI-94).
        let scan_lock = self.library_scan_lock(&stored.id);
        let _scan_guard = scan_lock.lock().expect("library scan lock poisoned");

        // Abort early if the library was already removed before we acquired the scan lock.
        {
            let guard = self.state.read().expect("catalog state poisoned");
            if !guard.libraries.iter().any(|l| l.id == stored.id) {
                return Err("library was removed before scan".to_string());
            }
        }

        let started = Instant::now();

        let Ok(root_meta) = fs::symlink_metadata(&stored.canonical_root) else {
            // Keep any previously indexed folders/images in read-only mode when the root is offline
            let mut guard = self.state.write().expect("catalog state poisoned");
            if !guard.libraries.iter().any(|l| l.id == stored.id) {
                return Err("library was removed during scan".to_string());
            }
            let prev = guard.summaries.get(&stored.id).cloned();
            let offline_summary = LibrarySummary {
                id: stored.id.clone(),
                name: stored.name.clone(),
                root_display: stored.display_root.clone(),
                available: false,
                folder_count: prev.as_ref().map_or(0, |s| s.folder_count),
                image_count: prev.as_ref().map_or(0, |s| s.image_count),
                added_at_ms: stored.added_at_ms,
            };
            guard.summaries.insert(stored.id.clone(), offline_summary);
            guard
                .folders_by_library
                .entry(stored.id.clone())
                .or_default();
            return Err("library folder is currently unavailable".to_string());
        };

        if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
            return Err("library root is no longer a regular directory".to_string());
        }

        let (prev_dir_cache, prev_images_by_folder): (
            HashMap<String, CachedDirMeta>,
            PrevImagesMap,
        ) = {
            let guard = self.state.read().expect("catalog state poisoned");
            let meta_map = guard
                .dir_cache_by_library
                .get(&stored.id)
                .cloned()
                .unwrap_or_default();
            let mut imgs_map = HashMap::with_capacity(meta_map.len());
            for meta in meta_map.values() {
                if let Some(imgs) = guard.images_by_folder.get(&meta.folder_id) {
                    imgs_map.insert(meta.folder_id.clone(), Arc::clone(imgs));
                }
            }
            (meta_map, imgs_map)
        };
        let had_previous_index = !prev_dir_cache.is_empty();

        let root_modified_ms = root_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| u64::try_from(d.as_millis()).ok())
            .unwrap_or(0);

        let discovered_counter = AtomicUsize::new(1);
        let scanned_counter = AtomicUsize::new(0);
        let any_content_changed = AtomicUsize::new(0);

        on_progress(ScanProgressEvent {
            library_id: stored.id.clone(),
            library_name: stored.name.clone(),
            scanned_dirs: 0,
            total_dirs: 1,
        });

        let scan_ctx = RecursiveScanCtx {
            library_id: &stored.id,
            library_name: &stored.name,
            prev_dir_cache: &prev_dir_cache,
            prev_images_by_folder: &prev_images_by_folder,
            discovered_counter: &discovered_counter,
            scanned_counter: &scanned_counter,
            any_content_changed: &any_content_changed,
            on_progress,
        };

        // Single-pass parallel recursive directory traversal on the dedicated scan pool
        // so filesystem scans never wait behind lower-priority image decodes (SHI-93).
        let scanned_dirs = crate::cpu_budget::scan_rayon_pool().install(|| {
            scan_dir_recursive_par(
                &scan_ctx,
                &stored.canonical_root,
                String::new(),
                root_modified_ms,
                0,
            )
        });

        let final_total = discovered_counter.load(Ordering::Relaxed);
        let final_done = scanned_counter.load(Ordering::Relaxed);
        if final_done > 0 {
            on_progress(ScanProgressEvent {
                library_id: stored.id.clone(),
                library_name: stored.name.clone(),
                scanned_dirs: final_done,
                total_dirs: final_total.max(final_done),
            });
        }

        let dir_count_changed = scanned_dirs.len() != prev_dir_cache.len();
        let changed = !had_previous_index
            || dir_count_changed
            || any_content_changed.load(Ordering::Relaxed) > 0;

        // Early exit when nothing on disk changed: avoid recomputing fingerprints,
        // rebuilding all lookup tables, taking the state write lock, or re-warming covers (SHI-93).
        if !changed {
            if !library_index_path(&self.data_dir, &stored.id).exists() {
                let index = PersistedLibraryIndex {
                    library_id: stored.id.clone(),
                    dirs: scanned_dirs
                        .iter()
                        .map(|d| PersistedDir {
                            folder_id: d.folder_id.clone(),
                            name: d.name.clone(),
                            relative_path: d.relative_path.clone(),
                            dir_modified_ms: d.dir_modified_ms,
                            added_at_ms: d.dir_added_at_ms,
                            images: d.images.iter().map(StoredImage::to_persisted).collect(),
                        })
                        .collect(),
                };
                if save_library_index_atomic(&self.data_dir, &index).is_ok() {
                    self.clear_library_index_dirty(&stored.id);
                }
            }
            let existing = {
                let guard = self.state.read().expect("catalog state poisoned");
                if !guard.libraries.iter().any(|l| l.id == stored.id) {
                    return Err("library was removed during scan".to_string());
                }
                guard
                    .summaries
                    .get(&stored.id)
                    .cloned()
                    .zip(guard.folders_by_library.get(&stored.id).cloned())
            };
            if let Some((library_summary, folder_entries)) = existing {
                let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                return Ok((
                    LibraryScanSummary {
                        library: library_summary,
                        folders: folder_entries.to_vec(),
                        scan_duration_ms: elapsed_ms,
                        thumbnails_warmed: 0,
                        migrated_metadata_count: 0,
                    },
                    false,
                ));
            }
        }

        let should_persist = changed || !library_index_path(&self.data_dir, &stored.id).exists();
        let persisted_index = if should_persist {
            Some(PersistedLibraryIndex {
                library_id: stored.id.clone(),
                dirs: scanned_dirs
                    .iter()
                    .map(|d| PersistedDir {
                        folder_id: d.folder_id.clone(),
                        name: d.name.clone(),
                        relative_path: d.relative_path.clone(),
                        dir_modified_ms: d.dir_modified_ms,
                        added_at_ms: d.dir_added_at_ms,
                        images: d.images.iter().map(StoredImage::to_persisted).collect(),
                    })
                    .collect(),
            })
        } else {
            None
        };

        // Compute folder fingerprints, natural sorting, parent/child rollups, and index
        // tables completely outside the write lock so `shiori://` image/thumbnail requests
        // are never stalled during large scans (SHI-54).
        let fingerprints: Vec<ScannedFolderFingerprint> = scanned_dirs
            .par_iter()
            .map(|dir| {
                let parts: Vec<ImageFingerprintPart<'_>> = dir
                    .images
                    .iter()
                    .take(8)
                    .map(|img| ImageFingerprintPart {
                        name: &img.name,
                        size_bytes: img.size_bytes,
                        modified_ms: img.modified_ms,
                    })
                    .collect();
                ScannedFolderFingerprint {
                    folder_id: dir.folder_id.clone(),
                    fingerprint: compute_folder_fingerprint(&parts),
                    folder_name: dir.name.clone(),
                    images: dir
                        .images
                        .iter()
                        .map(|img| (img.id.to_string_id(), img.name.to_string()))
                        .collect(),
                }
            })
            .collect();

        let prepared = prepare_scanned_library_state(stored, scanned_dirs, true);

        let (committed, all_active_ids) = {
            let mut guard = self.state.write().expect("catalog state poisoned");
            // Never resurrect a library that was removed while this scan was running (SHI-94).
            if !guard.libraries.iter().any(|l| l.id == stored.id) {
                return Err("library was removed during scan".to_string());
            }
            let committed = commit_prepared_library_state(prepared, &mut guard);
            let active_ids: HashSet<String> = guard.folder_disk_meta.keys().cloned().collect();
            (committed, active_ids)
        };
        drop(committed.old_images);
        let library_summary = committed.summary;
        let folder_entries = committed.folders;
        let cover_targets = committed.cover_targets;

        let migrated_metadata_count = self.metadata_store.as_ref().map_or(0, |store| {
            store.reconcile_folders(&fingerprints, &all_active_ids)
        });

        if let Some(ref index) = persisted_index
            && save_library_index_atomic(&self.data_dir, index).is_ok()
        {
            self.clear_library_index_dirty(&stored.id);
        }

        // Warm cover thumbnails asynchronously in a background thread so `add_library`
        // and `rescan_library` return immediately without blocking on image decoding.
        if warm_thumbnails && !cover_targets.is_empty() {
            let thumbs_root = Arc::clone(&self.thumbnails_dir);
            let max_bytes = self.max_thumb_cache_bytes.load(Ordering::Relaxed);
            let state_ref = Arc::clone(&self.state);
            let purge_lock = Arc::clone(&self.cache_purge_lock);
            let lib_id = stored.id.clone();
            let _ = std::thread::Builder::new()
                .name("shiori-cover-warmup".to_string())
                .spawn(move || {
                    let _ = crate::cpu_budget::lower_current_thread_priority(
                        crate::cpu_budget::WorkerPriority::Lowest,
                    );
                    let is_still_registered = || {
                        state_ref
                            .read()
                            .ok()
                            .is_some_and(|g| g.libraries.iter().any(|l| l.id == lib_id))
                    };
                    cover_targets.par_iter().for_each(|rec| {
                        let _guard = purge_lock.read().ok();
                        if !is_still_registered() {
                            return;
                        }
                        let lib_cache = library_cache_dir(&thumbs_root, &rec.library_id);
                        // Check disk cache BEFORE reading/decompressing archive entries (SHI-93).
                        if has_cached_thumbnail(
                            &lib_cache,
                            &rec.image_id,
                            rec.size_bytes,
                            rec.modified_ms,
                            ThumbnailSize::Grid,
                        ) {
                            return;
                        }
                        if let Some(entry_idx) = rec.archive_entry_index {
                            if let Ok(raw) = read_archive_entry_arc(
                                &rec.absolute_path,
                                entry_idx,
                                ArchiveReadIntent::SingleEntry,
                            ) {
                                let _ = get_or_create_thumbnail_from_bytes(
                                    &lib_cache,
                                    &rec.image_id,
                                    &raw,
                                    rec.extension,
                                    rec.size_bytes,
                                    rec.modified_ms,
                                    ThumbnailSize::Grid,
                                );
                            }
                        } else {
                            let _ = get_or_create_thumbnail(
                                &lib_cache,
                                &rec.image_id,
                                &rec.absolute_path,
                                rec.extension,
                                rec.size_bytes,
                                rec.modified_ms,
                            );
                        }
                    });
                    if is_still_registered() {
                        let _ = enforce_cache_size_limit_throttled(&thumbs_root, max_bytes);
                    }
                });
        }

        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok((
            LibraryScanSummary {
                library: library_summary,
                folders: folder_entries,
                scan_duration_ms: elapsed_ms,
                thumbnails_warmed: 0,
                migrated_metadata_count,
            },
            changed,
        ))
    }
}

fn hydrated_dirs_from_persisted(
    _stored: &StoredLibrary,
    persisted: PersistedLibraryIndex,
) -> Vec<ScannedDir> {
    persisted
        .dirs
        .into_iter()
        .map(|dir| ScannedDir {
            folder_id: dir.folder_id,
            name: dir.name,
            relative_path: dir.relative_path,
            dir_modified_ms: dir.dir_modified_ms,
            dir_added_at_ms: dir.added_at_ms,
            images: Arc::new(
                dir.images
                    .into_iter()
                    .map(StoredImage::from_persisted)
                    .collect(),
            ),
        })
        .collect()
}

fn dir_abs_path(root: &Path, relative_path: &str) -> PathBuf {
    if relative_path.is_empty() {
        root.to_path_buf()
    } else {
        let mut p = root.to_path_buf();
        for part in relative_path.split('/') {
            p.push(part);
        }
        p
    }
}

struct PreparedLibraryState {
    library_id: String,
    library_summary: LibrarySummary,
    folders_arc: Arc<Vec<FolderEntry>>,
    folder_disk_meta: Vec<(String, FolderDiskMeta)>,
    images_by_folder: Vec<(String, Arc<Vec<StoredImage>>)>,
    images_by_id: Vec<(CompactImageId, ImageLocator)>,
    dir_cache: HashMap<String, CachedDirMeta>,
    cover_targets: Vec<VerifiedImageRecord>,
}

/// Builds all sorted folder entries, parent/child rollups, image locators, and cover
/// targets purely in local memory without holding any lock on [`CatalogData`].
fn prepare_scanned_library_state(
    stored: &StoredLibrary,
    mut scanned_dirs: Vec<ScannedDir>,
    available: bool,
) -> PreparedLibraryState {
    scanned_dirs.sort_by(|a, b| natural_cmp(&a.relative_path, &b.relative_path));

    let mut dir_cache: HashMap<String, CachedDirMeta> = HashMap::with_capacity(scanned_dirs.len());
    for dir in &scanned_dirs {
        dir_cache.insert(
            dir.relative_path.clone(),
            CachedDirMeta {
                folder_id: dir.folder_id.clone(),
                name: dir.name.clone(),
                dir_modified_ms: dir.dir_modified_ms,
                dir_added_at_ms: dir.dir_added_at_ms,
            },
        );
    }

    // Build parent/child relationships and roll up total_image_count & cover_image_id bottom-up
    let mut index_by_rel: HashMap<&str, usize> = HashMap::with_capacity(scanned_dirs.len());
    for (idx, dir) in scanned_dirs.iter().enumerate() {
        index_by_rel.insert(dir.relative_path.as_str(), idx);
    }

    let mut children_indices: Vec<Vec<usize>> = vec![Vec::new(); scanned_dirs.len()];
    let mut parent_ids: Vec<Option<String>> = vec![None; scanned_dirs.len()];

    for (idx, dir) in scanned_dirs.iter().enumerate() {
        if let Some(parent_rel) = parent_relative_path(&dir.relative_path)
            && let Some(&p_idx) = index_by_rel.get(parent_rel.as_str())
        {
            parent_ids[idx] = Some(scanned_dirs[p_idx].folder_id.clone());
            children_indices[p_idx].push(idx);
        }
    }

    let mut total_counts: Vec<usize> = scanned_dirs.iter().map(|d| d.images.len()).collect();
    let mut covers: Vec<Option<String>> = scanned_dirs
        .iter()
        .map(|d| select_smart_cover_image(&d.images).map(|img| img.id.to_string_id()))
        .collect();

    let mut depth_order: Vec<usize> = (0..scanned_dirs.len()).collect();
    depth_order.sort_by_key(|&idx| std::cmp::Reverse(path_depth(&scanned_dirs[idx].relative_path)));

    for idx in depth_order {
        let mut sum = scanned_dirs[idx].images.len();
        let mut cover = covers[idx].clone();
        for &child_idx in &children_indices[idx] {
            sum += total_counts[child_idx];
            if cover.is_none() {
                cover.clone_from(&covers[child_idx]);
            }
        }
        total_counts[idx] = sum;
        covers[idx] = cover;
    }

    let total_images_estimate: usize = scanned_dirs.iter().map(|d| d.images.len()).sum();
    let shared_library_id: Arc<str> = Arc::from(stored.id.as_str());
    let shared_library_root: Arc<PathBuf> = Arc::new(stored.canonical_root.clone());

    let mut folder_entries: Vec<FolderEntry> = Vec::with_capacity(scanned_dirs.len());
    let mut folder_disk_meta: Vec<(String, FolderDiskMeta)> =
        Vec::with_capacity(scanned_dirs.len());
    let mut images_by_folder: Vec<(String, Arc<Vec<StoredImage>>)> =
        Vec::with_capacity(scanned_dirs.len());
    let mut images_by_id: Vec<(CompactImageId, ImageLocator)> =
        Vec::with_capacity(total_images_estimate);
    let mut local_image_lookup: HashMap<CompactImageId, (usize, usize)> =
        HashMap::with_capacity(scanned_dirs.len().min(MAX_WARMED_COVERS_PER_SCAN * 2));
    let mut total_images = 0usize;

    for (idx, dir) in scanned_dirs.into_iter().enumerate() {
        let image_count = dir.images.len();
        total_images += image_count;

        if total_counts[idx] == 0 && !dir.relative_path.is_empty() {
            continue;
        }

        let folder_id_arc: Arc<str> = Arc::from(dir.folder_id.as_str());
        let rel_box: Box<str> = dir.relative_path.as_str().into();

        let missing_pages = if children_indices[idx].is_empty() && dir.images.len() >= 2 {
            let names: Vec<&str> = dir.images.iter().map(|i| i.name.as_ref()).collect();
            detect_missing_page_numbers(&names)
        } else {
            Vec::new()
        };

        let folder_entry = FolderEntry {
            id: dir.folder_id.clone(),
            library_id: stored.id.clone(),
            parent_id: parent_ids[idx].clone(),
            name: if dir.relative_path.is_empty() {
                stored.name.clone()
            } else {
                dir.name
            },
            relative_path: dir.relative_path,
            image_count,
            subfolder_count: children_indices[idx].len(),
            total_image_count: total_counts[idx],
            cover_image_id: covers[idx].clone(),
            cover_version: None,
            missing_pages,
            added_at_ms: if dir.dir_added_at_ms > 0 {
                dir.dir_added_at_ms
            } else {
                dir.dir_modified_ms
            },
        };
        let kept_pos = folder_entries.len();
        folder_entries.push(folder_entry);

        folder_disk_meta.push((
            dir.folder_id.clone(),
            FolderDiskMeta {
                library_id: Arc::clone(&shared_library_id),
                library_root: Arc::clone(&shared_library_root),
                relative_path: rel_box,
            },
        ));

        if let Some(first_img) = dir.images.first() {
            local_image_lookup.insert(first_img.id.clone(), (kept_pos, 0));
        }
        for (img_idx, entry) in dir.images.iter().enumerate() {
            images_by_id.push((
                entry.id.clone(),
                ImageLocator {
                    folder_id: Arc::clone(&folder_id_arc),
                    index: img_idx,
                },
            ));
        }
        images_by_folder.push((dir.folder_id, dir.images));
    }

    let cover_targets: Vec<VerifiedImageRecord> = folder_entries
        .iter()
        .filter_map(|f| f.cover_image_id.as_ref())
        .filter_map(|cid| {
            let compact = CompactImageId::from_str_id(cid);
            let &(kept_pos, img_idx) = local_image_lookup.get(&compact)?;
            let img = images_by_folder.get(kept_pos)?.1.get(img_idx)?;
            let meta = &folder_disk_meta.get(kept_pos)?.1;
            Some(VerifiedImageRecord {
                image_id: cid.clone(),
                extension: img.extension,
                size_bytes: img.size_bytes,
                modified_ms: img.modified_ms,
                width: img.width,
                height: img.height,
                library_id: Arc::clone(&meta.library_id),
                absolute_path: meta.image_absolute_path(&img.name, img.archive_entry_index),
                library_root: Arc::clone(&meta.library_root),
                archive_entry_index: img.archive_entry_index,
            })
        })
        .take(MAX_WARMED_COVERS_PER_SCAN)
        .collect();

    let non_empty_folders = folder_entries
        .iter()
        .filter(|f| f.image_count > 0 || f.relative_path.is_empty())
        .count();

    let library_summary = LibrarySummary {
        id: stored.id.clone(),
        name: stored.name.clone(),
        root_display: stored.display_root.clone(),
        available,
        folder_count: non_empty_folders,
        image_count: total_images,
        added_at_ms: stored.added_at_ms,
    };

    PreparedLibraryState {
        library_id: stored.id.clone(),
        library_summary,
        folders_arc: Arc::new(folder_entries),
        folder_disk_meta,
        images_by_folder,
        images_by_id,
        dir_cache,
        cover_targets,
    }
}

struct CommittedLibraryState {
    summary: LibrarySummary,
    folders: Vec<FolderEntry>,
    cover_targets: Vec<VerifiedImageRecord>,
    old_images: Vec<Arc<Vec<StoredImage>>>,
}

/// Swaps a pre-built library index into [`CatalogData`] under a minimal write lock,
/// returning any replaced `Arc<Vec<StoredImage>>` so the caller can drop them outside the lock.
fn commit_prepared_library_state(
    mut prepared: PreparedLibraryState,
    state: &mut CatalogData,
) -> CommittedLibraryState {
    // Preserve any lazily computed dimensions / GIF animation flags populated while
    // the scan was running outside the write lock (SHI-94).
    type LazyImageMeta = (u64, u64, bool, bool, Option<u32>, Option<u32>);
    let mut lazy_meta_by_id: HashMap<CompactImageId, LazyImageMeta> = HashMap::new();
    let mut old_images: Vec<Arc<Vec<StoredImage>>> = Vec::new();
    if let Some(old_folders) = state.folders_by_library.remove(&prepared.library_id) {
        old_images.reserve(old_folders.len());
        for old in old_folders.iter() {
            state.folder_disk_meta.remove(&old.id);
            if let Some(old_imgs) = state.images_by_folder.remove(&old.id) {
                for img in old_imgs.iter() {
                    state.images_by_id.remove(&img.id);
                    if img.width.is_some() || (img.extension == "gif" && img.gif_checked) {
                        lazy_meta_by_id.insert(
                            img.id.clone(),
                            (
                                img.size_bytes,
                                img.modified_ms,
                                img.is_animated_gif,
                                img.gif_checked,
                                img.width,
                                img.height,
                            ),
                        );
                    }
                }
                old_images.push(old_imgs);
            }
        }
    }

    if !lazy_meta_by_id.is_empty() {
        for (_, imgs_arc) in &mut prepared.images_by_folder {
            let needs_merge = imgs_arc.iter().any(|img| {
                (img.width.is_none() || (img.extension == "gif" && !img.gif_checked))
                    && lazy_meta_by_id
                        .get(&img.id)
                        .is_some_and(|&(sz, mt, ..)| sz == img.size_bytes && mt == img.modified_ms)
            });
            if needs_merge {
                let mut cloned = (**imgs_arc).clone();
                for img in &mut cloned {
                    if let Some(&(sz, mt, anim, checked, w, h)) = lazy_meta_by_id.get(&img.id)
                        && sz == img.size_bytes
                        && mt == img.modified_ms
                    {
                        if img.width.is_none() && w.is_some() {
                            img.width = w;
                            img.height = h;
                        }
                        if img.extension == "gif" && !img.gif_checked && checked {
                            img.is_animated_gif = anim;
                            img.gif_checked = true;
                        }
                    }
                }
                *imgs_arc = Arc::new(cloned);
            }
        }
    }

    state
        .folder_disk_meta
        .reserve(prepared.folder_disk_meta.len());
    for (fid, meta) in prepared.folder_disk_meta {
        state.folder_disk_meta.insert(fid, meta);
    }
    state
        .images_by_folder
        .reserve(prepared.images_by_folder.len());
    for (fid, imgs) in prepared.images_by_folder {
        state.images_by_folder.insert(fid, imgs);
    }
    state.images_by_id.reserve(prepared.images_by_id.len());
    for (iid, loc) in prepared.images_by_id {
        state.images_by_id.insert(iid, loc);
    }

    let returned_folders = prepared.folders_arc.as_ref().clone();
    state.summaries.insert(
        prepared.library_id.clone(),
        prepared.library_summary.clone(),
    );
    state
        .folders_by_library
        .insert(prepared.library_id.clone(), prepared.folders_arc);
    state
        .dir_cache_by_library
        .insert(prepared.library_id, prepared.dir_cache);

    CommittedLibraryState {
        summary: prepared.library_summary,
        folders: returned_folders,
        cover_targets: prepared.cover_targets,
        old_images,
    }
}

struct DirIndexSnapshot {
    folder_id: String,
    name: String,
    relative_path: String,
    dir_modified_ms: u64,
    dir_added_at_ms: u64,
    images: Arc<Vec<StoredImage>>,
}

/// Takes a fast read-only snapshot of a library's folders and `Arc<Vec<StoredImage>>`
/// under a short read lock, then serializes and persists the binary index outside the lock.
fn persist_library_index_snapshot(
    data_dir: &Path,
    state: &Arc<RwLock<CatalogData>>,
    library_id: &str,
) {
    let snapshot: Option<Vec<DirIndexSnapshot>> = {
        let Ok(guard) = state.read() else {
            return;
        };
        if !guard.libraries.iter().any(|l| l.id == library_id) {
            return;
        }
        let Some(dir_cache) = guard.dir_cache_by_library.get(library_id) else {
            return;
        };
        let mut dirs = Vec::with_capacity(dir_cache.len());
        for (rel_path, meta) in dir_cache {
            let images = guard
                .images_by_folder
                .get(&meta.folder_id)
                .cloned()
                .unwrap_or_default();
            dirs.push(DirIndexSnapshot {
                folder_id: meta.folder_id.clone(),
                name: meta.name.clone(),
                relative_path: rel_path.clone(),
                dir_modified_ms: meta.dir_modified_ms,
                dir_added_at_ms: meta.dir_added_at_ms,
                images,
            });
        }
        Some(dirs)
    };

    let Some(dirs) = snapshot else {
        return;
    };

    let persisted = PersistedLibraryIndex {
        library_id: library_id.to_string(),
        dirs: dirs
            .into_iter()
            .map(|dir| PersistedDir {
                folder_id: dir.folder_id,
                name: dir.name,
                relative_path: dir.relative_path,
                dir_modified_ms: dir.dir_modified_ms,
                added_at_ms: dir.dir_added_at_ms,
                images: dir.images.iter().map(StoredImage::to_persisted).collect(),
            })
            .collect(),
    };
    let _ = save_library_index_atomic(data_dir, &persisted);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessError {
    NotFound,
    Forbidden,
}

struct ScannedDir {
    folder_id: String,
    name: String,
    relative_path: String,
    dir_modified_ms: u64,
    dir_added_at_ms: u64,
    images: Arc<Vec<StoredImage>>,
}

fn extract_modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn extract_added_at_ms(meta: &fs::Metadata, fallback_ms: u64) -> u64 {
    meta.created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .filter(|&ms| ms > 0)
        .or_else(|| {
            let m = extract_modified_ms(meta);
            (m > 0).then_some(m)
        })
        .unwrap_or(fallback_ms)
}

struct RecursiveScanCtx<'a, F> {
    library_id: &'a str,
    library_name: &'a str,
    prev_dir_cache: &'a HashMap<String, CachedDirMeta>,
    prev_images_by_folder: &'a HashMap<String, Arc<Vec<StoredImage>>>,
    discovered_counter: &'a AtomicUsize,
    scanned_counter: &'a AtomicUsize,
    any_content_changed: &'a AtomicUsize,
    on_progress: &'a F,
}

/// Single-pass parallel recursive directory scanner: reads each directory with `fs::read_dir`
/// exactly once (collecting both child directories and supported image files in the same loop)
/// and fans out subdirectories across `rayon`. Never opens GIF files during scanning.
fn scan_dir_recursive_par<F>(
    ctx: &RecursiveScanCtx<'_, F>,
    dir_path: &Path,
    rel_norm: String,
    dir_modified_ms: u64,
    depth: usize,
) -> Vec<ScannedDir>
where
    F: Fn(ScanProgressEvent) + Send + Sync,
{
    if depth >= MAX_SCAN_DEPTH {
        return Vec::new();
    }
    let Ok(read_dir) = fs::read_dir(dir_path) else {
        return Vec::new();
    };

    // Always inspect file entries in the directory (DirEntry::metadata() is free on Windows
    // because FindNextFile already returns size & mtime) so in-place file replacements that
    // leave the parent directory mtime untouched on NTFS are always detected (SHI-97).
    let cached_dir = ctx.prev_dir_cache.get(&rel_norm);
    let prev_images_arc: Option<&Arc<Vec<StoredImage>>> =
        cached_dir.and_then(|c| ctx.prev_images_by_folder.get(&c.folder_id));
    let prev_images_slice: Option<&[StoredImage]> = prev_images_arc.map(|arc| arc.as_slice());

    let mut subdirs: Vec<(PathBuf, String, u64)> = Vec::new();
    let mut images: Vec<StoredImage> = Vec::new();
    let mut all_reused = prev_images_slice.is_some();

    let prev_by_name: HashMap<&str, &StoredImage> = prev_images_slice
        .map(|slice| slice.iter().map(|img| (img.name.as_ref(), img)).collect())
        .unwrap_or_default();

    let mut archive_dirs: Vec<ScannedDir> = Vec::new();
    for entry in read_dir.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();

        if file_type.is_dir() {
            let Some(sub_name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let sub_rel = if rel_norm.is_empty() {
                sub_name.to_string()
            } else {
                format!("{rel_norm}/{sub_name}")
            };
            let sub_mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .and_then(|d| u64::try_from(d.as_millis()).ok())
                .unwrap_or(0);
            subdirs.push((path, sub_rel, sub_mtime));
            continue;
        }

        if !file_type.is_file() {
            continue;
        }

        // Index .cbz / .zip comic archives as virtual folders using Central Directory only
        if let Some(ext_os) = path.extension().and_then(|e| e.to_str())
            && is_supported_archive_extension(ext_os)
            && let Some(archive_name) = path.file_name().and_then(|s| s.to_str())
            && let Ok(meta) = entry.metadata()
            && !is_reparse_point(&meta)
            && meta.len() > 0
        {
            let archive_mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .and_then(|d| u64::try_from(d.as_millis()).ok())
                .unwrap_or(0);
            let archive_rel = if rel_norm.is_empty() {
                archive_name.to_string()
            } else {
                format!("{rel_norm}/{archive_name}")
            };
            let cached_archive = ctx
                .prev_dir_cache
                .get(&archive_rel)
                .filter(|c| archive_mtime > 0 && c.dir_modified_ms == archive_mtime);
            if let Some(cached) = cached_archive {
                let cached_imgs = ctx
                    .prev_images_by_folder
                    .get(&cached.folder_id)
                    .cloned()
                    .unwrap_or_else(|| Arc::new(Vec::new()));
                archive_dirs.push(ScannedDir {
                    folder_id: cached.folder_id.clone(),
                    name: cached.name.clone(),
                    relative_path: archive_rel,
                    dir_modified_ms: cached.dir_modified_ms,
                    dir_added_at_ms: cached.dir_added_at_ms,
                    images: cached_imgs,
                });
            } else if let Ok(entries) = inspect_archive(&path)
                && !entries.is_empty()
            {
                let archive_added_at_ms = extract_added_at_ms(&meta, archive_mtime);
                let folder_id =
                    hash_prefixed_id("fld", &format!("{}:{archive_rel}", ctx.library_id));
                let archived_images: Vec<StoredImage> = entries
                    .into_iter()
                    .map(|e| StoredImage {
                        id: CompactImageId::from_hash_input(&format!(
                            "{}:{archive_rel}#{}",
                            ctx.library_id, e.entry_index
                        )),
                        name: Box::from(e.display_name),
                        extension: e.extension,
                        size_bytes: e.uncompressed_bytes,
                        modified_ms: archive_mtime,
                        is_animated_gif: false,
                        gif_checked: e.extension != "gif",
                        dims_checked: false,
                        width: None,
                        height: None,
                        archive_entry_index: Some(e.entry_index),
                    })
                    .collect();
                ctx.any_content_changed.fetch_add(1, Ordering::Relaxed);
                archive_dirs.push(ScannedDir {
                    folder_id,
                    name: archive_name.to_string(),
                    relative_path: archive_rel,
                    dir_modified_ms: archive_mtime,
                    dir_added_at_ms: archive_added_at_ms,
                    images: Arc::new(archived_images),
                });
            }
            continue;
        }

        let Some(ext) = supported_extension(&path) else {
            continue;
        };
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size_bytes = meta.len();
        if size_bytes == 0 {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| u64::try_from(d.as_millis()).ok())
            .unwrap_or(0);

        let reused = prev_by_name
            .get(file_name)
            .copied()
            .filter(|prev| prev.size_bytes == size_bytes && prev.modified_ms == modified_ms);

        if let Some(prev) = reused {
            images.push(prev.clone());
        } else {
            all_reused = false;
            let img_rel = if rel_norm.is_empty() {
                file_name.to_string()
            } else {
                format!("{rel_norm}/{file_name}")
            };
            let image_id =
                CompactImageId::from_hash_input(&format!("{}:{img_rel}", ctx.library_id));

            // Lazy GIF animation detection: never open GIF files during scanning.
            images.push(StoredImage {
                id: image_id,
                name: Box::from(file_name),
                extension: ext,
                size_bytes,
                modified_ms,
                is_animated_gif: false,
                gif_checked: ext != "gif",
                dims_checked: false,
                width: None,
                height: None,
                archive_entry_index: None,
            });
        }
    }

    if !subdirs.is_empty() {
        ctx.discovered_counter
            .fetch_add(subdirs.len(), Ordering::Relaxed);
    }

    let current_dir = if all_reused
        && let (Some(cached), Some(prev_arc)) = (cached_dir, prev_images_arc)
        && images.len() == prev_arc.len()
    {
        ScannedDir {
            folder_id: cached.folder_id.clone(),
            name: cached.name.clone(),
            relative_path: rel_norm,
            dir_modified_ms,
            dir_added_at_ms: cached.dir_added_at_ms,
            images: Arc::clone(prev_arc),
        }
    } else {
        images.sort_by(|a, b| natural_cmp(&a.name, &b.name));
        if prev_images_slice != Some(images.as_slice()) {
            ctx.any_content_changed.fetch_add(1, Ordering::Relaxed);
        }
        let dir_added_at_ms = cached_dir
            .map(|c| c.dir_added_at_ms)
            .filter(|&ms| ms > 0)
            .unwrap_or_else(|| {
                fs::metadata(dir_path).ok().map_or(dir_modified_ms, |m| {
                    extract_added_at_ms(&m, dir_modified_ms)
                })
            });
        let name = dir_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let folder_id = hash_prefixed_id("fld", &format!("{}:{rel_norm}", ctx.library_id));
        ScannedDir {
            folder_id,
            name,
            relative_path: rel_norm,
            dir_modified_ms,
            dir_added_at_ms,
            images: Arc::new(images),
        }
    };

    let done = ctx.scanned_counter.fetch_add(1, Ordering::Relaxed) + 1;
    let total = ctx.discovered_counter.load(Ordering::Relaxed).max(done);
    if done.is_multiple_of(PROGRESS_EMIT_STEP) {
        (ctx.on_progress)(ScanProgressEvent {
            library_id: ctx.library_id.to_string(),
            library_name: ctx.library_name.to_string(),
            scanned_dirs: done,
            total_dirs: total,
        });
    }

    if subdirs.is_empty() {
        let mut out = Vec::with_capacity(archive_dirs.len() + 1);
        out.push(current_dir);
        out.append(&mut archive_dirs);
        return out;
    }

    let mut children: Vec<ScannedDir> = if depth + 1 >= MAX_SCAN_DEPTH {
        Vec::new()
    } else {
        subdirs
            .into_par_iter()
            .flat_map(|(sub_path, sub_rel, sub_mtime)| {
                scan_dir_recursive_par(ctx, &sub_path, sub_rel, sub_mtime, depth + 1)
            })
            .collect()
    };

    let mut out = Vec::with_capacity(children.len() + archive_dirs.len() + 1);
    out.push(current_dir);
    out.append(&mut archive_dirs);
    out.append(&mut children);
    out
}

/// Scans up to `max_total_dirs` directories (root + first N folders in natural BFS order)
/// so the first load of a large library renders immediately while the remainder is indexed
/// in the background (SHI-43).
fn scan_dirs_bfs_limited(
    library_id: &str,
    root_path: &Path,
    root_modified_ms: u64,
    max_total_dirs: usize,
) -> (Vec<ScannedDir>, bool) {
    let mut queue: VecDeque<(PathBuf, String, u64)> = VecDeque::new();
    queue.push_back((root_path.to_path_buf(), String::new(), root_modified_ms));

    let mut out: Vec<ScannedDir> = Vec::with_capacity(max_total_dirs.min(64));
    let mut has_more = false;

    while let Some((dir_path, rel_norm, dir_modified_ms)) = queue.pop_front() {
        if out.len() >= max_total_dirs {
            has_more = true;
            break;
        }
        let Ok(read_dir) = fs::read_dir(&dir_path) else {
            continue;
        };

        let mut subdirs: Vec<(PathBuf, String, u64)> = Vec::new();
        let mut images: Vec<StoredImage> = Vec::new();
        let mut archive_entries: Vec<(PathBuf, String, String, u64)> = Vec::new();

        for entry in read_dir.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                let Some(sub_name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                let sub_rel = if rel_norm.is_empty() {
                    sub_name.to_string()
                } else {
                    format!("{rel_norm}/{sub_name}")
                };
                let sub_mtime = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .and_then(|d| u64::try_from(d.as_millis()).ok())
                    .unwrap_or(0);
                subdirs.push((path, sub_rel, sub_mtime));
                continue;
            }

            if !file_type.is_file() {
                continue;
            }

            if let Some(ext_os) = path.extension().and_then(|e| e.to_str())
                && is_supported_archive_extension(ext_os)
                && let Some(archive_name) = path.file_name().and_then(|s| s.to_str())
                && let Ok(meta) = entry.metadata()
                && !is_reparse_point(&meta)
                && meta.len() > 0
            {
                let archive_mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .and_then(|d| u64::try_from(d.as_millis()).ok())
                    .unwrap_or(0);
                let archive_name_owned = archive_name.to_string();
                let archive_rel = if rel_norm.is_empty() {
                    archive_name_owned.clone()
                } else {
                    format!("{rel_norm}/{archive_name_owned}")
                };
                archive_entries.push((path, archive_name_owned, archive_rel, archive_mtime));
                continue;
            }

            let Some(ext) = supported_extension(&path) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if is_reparse_point(&meta) {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let size_bytes = meta.len();
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .and_then(|d| u64::try_from(d.as_millis()).ok())
                .unwrap_or(0);
            let img_rel = if rel_norm.is_empty() {
                file_name.to_string()
            } else {
                format!("{rel_norm}/{file_name}")
            };
            let image_id = CompactImageId::from_hash_input(&format!("{library_id}:{img_rel}"));
            images.push(StoredImage {
                id: image_id,
                name: Box::from(file_name),
                extension: ext,
                size_bytes,
                modified_ms,
                is_animated_gif: false,
                gif_checked: ext != "gif",
                dims_checked: false,
                width: None,
                height: None,
                archive_entry_index: None,
            });
        }

        images.sort_by(|a, b| natural_cmp(&a.name, &b.name));
        let dir_added_at_ms = fs::metadata(&dir_path).ok().map_or(dir_modified_ms, |m| {
            extract_added_at_ms(&m, dir_modified_ms)
        });
        let name = dir_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let folder_id = hash_prefixed_id("fld", &format!("{library_id}:{rel_norm}"));
        out.push(ScannedDir {
            folder_id,
            name,
            relative_path: rel_norm,
            dir_modified_ms,
            dir_added_at_ms,
            images: Arc::new(images),
        });

        archive_entries.sort_by(|a, b| natural_cmp(&a.1, &b.1));
        for (arc_path, arc_name, arc_rel, arc_mtime) in archive_entries {
            if out.len() >= max_total_dirs {
                has_more = true;
                break;
            }
            if let Ok(entries) = inspect_archive(&arc_path)
                && !entries.is_empty()
            {
                let arc_imgs: Vec<StoredImage> = entries
                    .into_iter()
                    .map(|item| {
                        let img_id = CompactImageId::from_hash_input(&format!(
                            "{library_id}:{arc_rel}#{}",
                            item.entry_index
                        ));
                        StoredImage {
                            id: img_id,
                            name: Box::from(item.display_name),
                            extension: item.extension,
                            size_bytes: item.uncompressed_bytes,
                            modified_ms: arc_mtime,
                            is_animated_gif: false,
                            gif_checked: item.extension != "gif",
                            dims_checked: false,
                            width: None,
                            height: None,
                            archive_entry_index: Some(item.entry_index),
                        }
                    })
                    .collect();
                let arc_added = fs::metadata(&arc_path)
                    .ok()
                    .map_or(arc_mtime, |m| extract_added_at_ms(&m, arc_mtime));
                let arc_folder_id = hash_prefixed_id("fld", &format!("{library_id}:{arc_rel}"));
                out.push(ScannedDir {
                    folder_id: arc_folder_id,
                    name: arc_name,
                    relative_path: arc_rel,
                    dir_modified_ms: arc_mtime,
                    dir_added_at_ms: arc_added,
                    images: Arc::new(arc_imgs),
                });
            }
        }

        subdirs.sort_by(|a, b| natural_cmp(&a.1, &b.1));
        for sub in subdirs {
            if out.len() + queue.len() >= max_total_dirs {
                has_more = true;
                break;
            }
            queue.push_back(sub);
        }
    }

    (out, has_more)
}

/// Scans ONLY direct supported image files inside `dir_path` without recursing into
/// subdirectories or inspecting archive files (used when opening a single image from OS
/// Explorer, SHI-49).
fn scan_single_dir_flat_images_only(
    library_id: &str,
    dir_path: &Path,
    dir_modified_ms: u64,
) -> ScannedDir {
    let mut images: Vec<StoredImage> = Vec::new();
    if let Ok(read_dir) = fs::read_dir(dir_path) {
        for entry in read_dir.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() || !ft.is_file() {
                continue;
            }
            let path = entry.path();
            let Some(ext) = supported_extension(&path) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if is_reparse_point(&meta) || meta.len() == 0 {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let modified_ms = extract_modified_ms(&meta);
            let image_id = CompactImageId::from_hash_input(&format!("{library_id}:{file_name}"));
            images.push(StoredImage {
                id: image_id,
                name: Box::from(file_name),
                extension: ext,
                size_bytes: meta.len(),
                modified_ms,
                is_animated_gif: false,
                gif_checked: ext != "gif",
                dims_checked: false,
                width: None,
                height: None,
                archive_entry_index: None,
            });
        }
    }
    images.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    let dir_added_at_ms = fs::metadata(dir_path).ok().map_or(dir_modified_ms, |m| {
        extract_added_at_ms(&m, dir_modified_ms)
    });
    let name = dir_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let folder_id = hash_prefixed_id("fld", &format!("{library_id}:"));
    ScannedDir {
        folder_id,
        name,
        relative_path: String::new(),
        dir_modified_ms,
        dir_added_at_ms,
        images: Arc::new(images),
    }
}

/// Selects the best default cover image for a folder (SHI-163):
/// 1. Explicit cover filenames (`cover.*`, `folder.*`, `front.*`, `frontcover.*`, `*_cover.*`, `cover_*.*`).
/// 2. First substantial (`>= 10 KiB`) non-credits/non-blank page (when the folder contains at least one
///    image `>= 10 KiB`, so tiny synthetic test fixtures still work).
/// 3. First non-credits/non-blank image, or finally `images.first()`.
///
/// User-defined custom covers (SHI-73) are applied later in `list_library_folders` and always take priority.
fn select_smart_cover_image(images: &[StoredImage]) -> Option<&StoredImage> {
    const MIN_SUBSTANTIAL_COVER_BYTES: u64 = 10 * 1024;

    if images.is_empty() {
        return None;
    }

    let has_substantial = images
        .iter()
        .any(|img| img.size_bytes >= MIN_SUBSTANTIAL_COVER_BYTES);

    // 1. Explicit cover file name (prefer substantial if available)
    if has_substantial
        && let Some(explicit) = images.iter().find(|img| {
            img.size_bytes >= MIN_SUBSTANTIAL_COVER_BYTES && is_explicit_cover_name(&img.name)
        })
    {
        return Some(explicit);
    }
    if let Some(explicit) = images.iter().find(|img| is_explicit_cover_name(&img.name)) {
        return Some(explicit);
    }

    // 2. First substantial non-credits/non-blank page
    if has_substantial
        && let Some(page) = images.iter().find(|img| {
            img.size_bytes >= MIN_SUBSTANTIAL_COVER_BYTES && !is_ignored_cover_candidate(&img.name)
        })
    {
        return Some(page);
    }

    // 3. First non-credits/non-blank image, then fallback to first image
    images
        .iter()
        .find(|img| !is_ignored_cover_candidate(&img.name))
        .or_else(|| images.first())
}

fn file_stem_slice(file_name: &str) -> &str {
    let raw = match file_name.rfind('.') {
        Some(dot) if dot > 0 => &file_name[..dot],
        _ => file_name,
    };
    raw.trim()
}

fn is_explicit_cover_name(file_name: &str) -> bool {
    let stem = file_stem_slice(file_name);
    let bytes = stem.as_bytes();
    if bytes.len() < 5 {
        return false;
    }
    // Fast reject for numbered pages (e.g. `0001.webp`): all explicit cover patterns
    // either start with `c`/`f` (`cover*`, `folder`, `front*`) or end with `r` (`*_cover`).
    let first = bytes[0].to_ascii_lowercase();
    let last = bytes[bytes.len() - 1].to_ascii_lowercase();
    if first != b'c' && first != b'f' && last != b'r' {
        return false;
    }
    const EXACT_NAMES: &[&str] = &[
        "cover",
        "folder",
        "front",
        "frontcover",
        "front_cover",
        "front-cover",
    ];
    if EXACT_NAMES
        .iter()
        .any(|name| stem.eq_ignore_ascii_case(name))
    {
        return true;
    }
    const COVER: &[u8] = b"cover";
    if bytes.len() > COVER.len() {
        if bytes[..COVER.len()].eq_ignore_ascii_case(COVER)
            && matches!(bytes[COVER.len()], b'_' | b'-' | b' ')
        {
            return true;
        }
        let tail_start = bytes.len() - COVER.len();
        if bytes[tail_start..].eq_ignore_ascii_case(COVER)
            && matches!(bytes[tail_start - 1], b'_' | b'-' | b' ')
        {
            return true;
        }
    }
    false
}

fn is_ignored_cover_candidate(file_name: &str) -> bool {
    let stem = file_stem_slice(file_name);
    let bytes = stem.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    const IGNORED_WORDS: &[&str] = &[
        "credit",
        "credits",
        "blank",
        "spacer",
        "readme",
        "notes",
        "info",
        "recruit",
        "recruitment",
        "disclaimer",
        "banner",
        "thumb",
        "thumbs",
    ];
    for &kw in IGNORED_WORDS {
        let kb = kw.as_bytes();
        if bytes.len() == kb.len() && bytes.eq_ignore_ascii_case(kb) {
            return true;
        }
        if bytes.len() > kb.len() {
            if bytes[..kb.len()].eq_ignore_ascii_case(kb)
                && matches!(bytes[kb.len()], b'_' | b'-' | b' ')
            {
                return true;
            }
            let tail_start = bytes.len() - kb.len();
            if bytes[tail_start..].eq_ignore_ascii_case(kb)
                && matches!(bytes[tail_start - 1], b'_' | b'-' | b' ')
            {
                return true;
            }
        }
    }
    false
}

fn starts_with_ignored_page_keyword(s: &str) -> bool {
    const IGNORED_KEYWORDS: &[&str] = &[
        "cover", "credit", "credits", "thumb", "folder", "banner", "readme", "notes", "info",
        "extra", "omake", "bonus",
    ];
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes[0].is_ascii_digit() {
        return false;
    }
    for &kw in IGNORED_KEYWORDS {
        if bytes.len() >= kw.len()
            && bytes[..kw.len()].eq_ignore_ascii_case(kw.as_bytes())
            && (bytes.len() == kw.len() || matches!(bytes[kw.len()], b'_' | b'-' | b' '))
        {
            return true;
        }
    }
    false
}

/// Extracts a positive integer page number from an image filename, ignoring
/// non-numbered special files (covers, credits, extras), bracketed tags, and
/// fractional bonus pages (e.g. `012.5.jpg`). Split pages like `012a.jpg` / `012b.jpg`
/// map to `12` so they do not create false gaps (SHI-167).
fn extract_page_number(file_name: &str) -> Option<u32> {
    let raw_stem = match file_name.rfind('.') {
        Some(dot) if dot > 0 => &file_name[..dot],
        _ => file_name,
    };
    let stem = raw_stem.trim();
    if stem.is_empty() {
        return None;
    }

    // Zero-allocation fast path when there are no bracketed/parenthesized tags
    let owned_cleaned: String;
    let trimmed = if stem.as_bytes().iter().any(|&b| b == b'[' || b == b'(') {
        let mut cleaned = String::with_capacity(stem.len());
        let mut bracket_depth = 0usize;
        let mut paren_depth = 0usize;
        for ch in stem.chars() {
            match ch {
                '[' => bracket_depth += 1,
                ']' => bracket_depth = bracket_depth.saturating_sub(1),
                '(' => paren_depth += 1,
                ')' => paren_depth = paren_depth.saturating_sub(1),
                _ if bracket_depth == 0 && paren_depth == 0 => cleaned.push(ch),
                _ => {}
            }
        }
        owned_cleaned = cleaned;
        owned_cleaned.trim()
    } else {
        stem
    };

    if trimmed.is_empty() || starts_with_ignored_page_keyword(trimmed) {
        return None;
    }

    // Find the last numeric token in `trimmed` (skipping decimal fractions like `12.5`).
    let bytes = trimmed.as_bytes();
    let mut i = bytes.len();
    while i > 0 {
        // Allow a single trailing ASCII letter suffix on split pages (e.g. `012a`, `012b`)
        if i == bytes.len()
            && bytes[i - 1].is_ascii_alphabetic()
            && i >= 2
            && bytes[i - 2].is_ascii_digit()
        {
            i -= 1;
        }
        if bytes[i - 1].is_ascii_digit() {
            let end = i;
            while i > 0 && bytes[i - 1].is_ascii_digit() {
                i -= 1;
            }
            let start = i;
            // If immediately preceded by `.` or `,` with a digit before it, it's a fractional page (e.g. 12.5) -> skip
            if start >= 2
                && (bytes[start - 1] == b'.' || bytes[start - 1] == b',')
                && bytes[start - 2].is_ascii_digit()
            {
                return None;
            }
            let token = &trimmed[start..end];
            if token.len() > 6 {
                // Likely a timestamp or random ID (e.g. 20261229) rather than a page number
                return None;
            }
            let parsed = token.parse::<u32>().ok()?;
            return (parsed > 0).then_some(parsed);
        }
        i -= 1;
    }
    None
}

/// Detects missing integer page numbers inside a chapter folder (SHI-167).
///
/// Guardrails to avoid false positives on unnumbered art folders or random IDs:
/// - Requires at least 2 distinct numbered pages.
/// - Span `max - min` must be `<= 500`.
/// - Density `distinct_count / (max - min + 1)` must be at least 50%.
/// - Caps returned missing list at 50 entries.
#[must_use]
pub fn detect_missing_page_numbers(image_names: &[&str]) -> Vec<u32> {
    const MAX_PAGE_SPAN: u32 = 500;
    const MAX_REPORTED_MISSING: usize = 50;

    if image_names.len() < 2 {
        return Vec::new();
    }

    let mut numbers = Vec::with_capacity(image_names.len());
    let mut is_sorted = true;
    let mut prev = 0u32;

    for name in image_names {
        if let Some(num) = extract_page_number(name) {
            if num < prev {
                is_sorted = false;
            }
            prev = num;
            numbers.push(num);
        }
    }

    if numbers.len() < 2 {
        return Vec::new();
    }
    if !is_sorted {
        numbers.sort_unstable();
    }
    numbers.dedup();

    if numbers.len() < 2 {
        return Vec::new();
    }
    let min_page = numbers[0];
    let max_page = numbers[numbers.len() - 1];
    if max_page <= min_page {
        return Vec::new();
    }
    let span = max_page - min_page;
    if span > MAX_PAGE_SPAN {
        return Vec::new();
    }
    let expected_count = (span + 1) as usize;
    // Complete sequence fast path: no missing pages
    if numbers.len() == expected_count {
        return Vec::new();
    }
    // Require at least 50% density so sparse/random numbering never triggers false warnings.
    if numbers.len().saturating_mul(2) < expected_count {
        return Vec::new();
    }

    let mut missing = Vec::new();
    for pair in numbers.windows(2) {
        for page in (pair[0] + 1)..pair[1] {
            missing.push(page);
            if missing.len() >= MAX_REPORTED_MISSING {
                return missing;
            }
        }
    }
    missing
}

fn static_extension(ext: &str) -> &'static str {
    SUPPORTED_IMAGE_EXTENSIONS
        .iter()
        .copied()
        .find(|candidate| candidate.eq_ignore_ascii_case(ext))
        .unwrap_or("bin")
}

fn supported_extension(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?;
    SUPPORTED_IMAGE_EXTENSIONS
        .iter()
        .copied()
        .find(|candidate| candidate.eq_ignore_ascii_case(ext))
}

fn parent_relative_path(rel: &str) -> Option<String> {
    if rel.is_empty() {
        return None;
    }
    match rel.rfind('/') {
        Some(idx) => Some(rel[..idx].to_string()),
        None => Some(String::new()),
    }
}

fn path_depth(rel: &str) -> usize {
    if rel.is_empty() {
        0
    } else {
        rel.bytes().filter(|&b| b == b'/').count() + 1
    }
}

fn is_reparse_point(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
static SYMLINK_METADATA_CALLS: AtomicUsize = AtomicUsize::new(0);

fn checked_symlink_metadata(path: &Path) -> std::io::Result<fs::Metadata> {
    #[cfg(test)]
    SYMLINK_METADATA_CALLS.fetch_add(1, Ordering::Relaxed);
    fs::symlink_metadata(path)
}

/// Verifies that `dir_path` is strictly inside `root` (or equal to `root`) and that no
/// directory component from `root` to `dir_path` is a symlink/junction (SHI-141).
fn verify_dir_chain_under_root(dir_path: &Path, root: &Path) -> Result<(), AccessError> {
    if !dir_path.starts_with(root) {
        return Err(AccessError::Forbidden);
    }
    let rel = dir_path
        .strip_prefix(root)
        .map_err(|_| AccessError::Forbidden)?;
    let mut cursor = root.to_path_buf();
    let root_meta = checked_symlink_metadata(&cursor).map_err(|_| AccessError::NotFound)?;
    if is_reparse_point(&root_meta) || !root_meta.is_dir() {
        return Err(AccessError::Forbidden);
    }

    for comp in rel.components() {
        match comp {
            Component::Normal(part) => cursor.push(part),
            _ => return Err(AccessError::Forbidden),
        }
        let meta = checked_symlink_metadata(&cursor).map_err(|_| AccessError::NotFound)?;
        if is_reparse_point(&meta) || !meta.is_dir() {
            return Err(AccessError::Forbidden);
        }
    }
    Ok(())
}

/// Verifies a single regular file directly inside an already-verified directory `verified_dir`
/// using a single `symlink_metadata` syscall (SHI-141).
fn verify_regular_file_in_verified_dir(
    file_path: &Path,
    verified_dir: &Path,
) -> Result<(), AccessError> {
    let rel = file_path
        .strip_prefix(verified_dir)
        .map_err(|_| AccessError::Forbidden)?;
    let mut comps = rel.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => return Err(AccessError::Forbidden),
    }
    let meta = checked_symlink_metadata(file_path).map_err(|_| AccessError::NotFound)?;
    if !meta.is_file() || is_reparse_point(&meta) {
        return Err(AccessError::Forbidden);
    }
    Ok(())
}

fn verify_regular_file_under_root(file_path: &Path, root: &Path) -> Result<(), AccessError> {
    if !file_path.starts_with(root) {
        return Err(AccessError::Forbidden);
    }

    // Verify no component between root and file_path was swapped with a symlink/junction,
    // without re-statting the final file component twice (SHI-141).
    let rel = file_path
        .strip_prefix(root)
        .map_err(|_| AccessError::Forbidden)?;
    let mut cursor = root.to_path_buf();
    let root_meta = checked_symlink_metadata(&cursor).map_err(|_| AccessError::NotFound)?;
    if is_reparse_point(&root_meta) || !root_meta.is_dir() {
        return Err(AccessError::Forbidden);
    }

    let mut last_meta: Option<fs::Metadata> = None;
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => cursor.push(part),
            _ => return Err(AccessError::Forbidden),
        }
        let meta = checked_symlink_metadata(&cursor).map_err(|_| AccessError::NotFound)?;
        if is_reparse_point(&meta) {
            return Err(AccessError::Forbidden);
        }
        last_meta = Some(meta);
    }

    let Some(final_meta) = last_meta else {
        return Err(AccessError::Forbidden);
    };
    if !final_meta.is_file() {
        return Err(AccessError::Forbidden);
    }

    Ok(())
}

fn is_filesystem_root(canonical_path: &Path) -> bool {
    let normal_count = canonical_path
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
        .count();
    normal_count == 0
}

fn paths_overlap(a: &Path, b: &Path) -> bool {
    a == b || a.starts_with(b) || b.starts_with(a)
}

fn strip_verbatim_prefix(path: &Path) -> String {
    crate::folder_ops::strip_windows_verbatim_prefix(path)
}

fn hash_id_u128(prefix: &str, input: &str) -> u128 {
    let mut hasher = Sha256::new();
    hasher.update(prefix.as_bytes());
    hasher.update(b":");
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut buf = [0u8; 16];
    buf[4..16].copy_from_slice(&digest[..12]);
    u128::from_be_bytes(buf)
}

fn format_prefixed_id_u128(prefix: &str, value: u128) -> String {
    let bytes = value.to_be_bytes();
    let mut hex = String::with_capacity(prefix.len() + 1 + 24);
    hex.push_str(prefix);
    hex.push('_');
    for byte in &bytes[4..16] {
        use std::fmt::Write;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

fn parse_prefixed_id_u128(prefix: &str, raw: &str) -> Option<u128> {
    let rest = raw.strip_prefix(prefix)?.strip_prefix('_')?;
    if rest.len() != 24 {
        return None;
    }
    u128::from_str_radix(rest, 16).ok()
}

fn hash_prefixed_id(prefix: &str, input: &str) -> String {
    format_prefixed_id_u128(prefix, hash_id_u128(prefix, input))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn validate_online_library_root(
    chosen_root: &Path,
    existing: &[StoredLibrary],
    added_at_ms: u64,
) -> Result<StoredLibrary, String> {
    let sym_meta = fs::symlink_metadata(chosen_root)
        .map_err(|_| "selected folder does not exist or cannot be read".to_string())?;
    if is_reparse_point(&sym_meta) || !sym_meta.is_dir() {
        return Err("selected path must be a real directory, not a symbolic link".to_string());
    }

    let canonical_root =
        fs::canonicalize(chosen_root).map_err(|e| format!("failed to canonicalize folder: {e}"))?;

    if is_filesystem_root(&canonical_root) {
        return Err("cannot add an entire drive root as a library".to_string());
    }

    for lib in existing {
        if paths_overlap(&lib.canonical_root, &canonical_root) {
            return Err(format!(
                "folder overlaps with existing library '{}'",
                lib.name
            ));
        }
    }

    let display_root = strip_verbatim_prefix(&canonical_root);
    let name = canonical_root
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or(&display_root)
        .to_string();
    let id = hash_prefixed_id("lib", &display_root);

    Ok(StoredLibrary {
        id,
        name,
        canonical_root,
        display_root,
        added_at_ms,
    })
}

fn validate_loaded_library_entry(
    entry: &StoredLibrary,
    accepted: &[StoredLibrary],
    verify_online: bool,
) -> Result<StoredLibrary, String> {
    if !entry.canonical_root.is_absolute()
        || entry
            .canonical_root
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("library root must be an absolute normalized path".to_string());
    }
    if is_filesystem_root(&entry.canonical_root) {
        return Err("cannot load a drive root as a library".to_string());
    }

    if verify_online && fs::symlink_metadata(&entry.canonical_root).is_ok() {
        return validate_online_library_root(&entry.canonical_root, accepted, entry.added_at_ms);
    }

    // Offline library (e.g. disconnected external drive): still enforce non-root,
    // non-overlapping confinement, and always recompute `id` from `display_root`.
    for lib in accepted {
        if paths_overlap(&lib.canonical_root, &entry.canonical_root) {
            return Err(format!(
                "offline library overlaps with existing library '{}'",
                lib.name
            ));
        }
    }
    let display_root = strip_verbatim_prefix(&entry.canonical_root);
    let name = entry
        .canonical_root
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or(&display_root)
        .to_string();
    let id = hash_prefixed_id("lib", &display_root);

    Ok(StoredLibrary {
        id,
        name,
        canonical_root: entry.canonical_root.clone(),
        display_root,
        added_at_ms: entry.added_at_ms,
    })
}

fn backup_corrupt_libraries_file(file_path: &Path) -> Option<PathBuf> {
    let stamp = now_epoch_ms();
    let backup_name = format!("{LIBRARIES_FILE_NAME}.corrupt-{stamp}");
    let backup_path = file_path.with_file_name(backup_name);
    if fs::rename(file_path, &backup_path).is_ok() {
        return Some(backup_path);
    }
    if fs::copy(file_path, &backup_path).is_ok() {
        return Some(backup_path);
    }
    None
}

fn parse_libraries_payload(raw: &str) -> Result<Vec<StoredLibrary>, String> {
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("invalid JSON: {e}"))?;
    if val.is_array() {
        // Legacy v1 format: raw JSON array of StoredLibrary
        return serde_json::from_value::<Vec<StoredLibrary>>(val)
            .map_err(|e| format!("invalid v1 libraries array: {e}"));
    }
    if let Some(version) = val.get("version").and_then(serde_json::Value::as_u64) {
        if version == u64::from(LIBRARIES_SCHEMA_VERSION) {
            let parsed = serde_json::from_value::<PersistedLibrariesFile>(val)
                .map_err(|e| format!("invalid v2 libraries schema: {e}"))?;
            return Ok(parsed.libraries);
        }
        return Err(format!(
            "unsupported libraries.json schema version {version}"
        ));
    }
    Err("unrecognized libraries.json format".to_string())
}

fn load_stored_libraries(file_path: &Path, verify_online: bool) -> LoadedLibraries {
    let raw = match fs::read_to_string(file_path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return LoadedLibraries {
                libraries: Vec::new(),
                warnings: Vec::new(),
            };
        }
        Err(err) => {
            let backup = backup_corrupt_libraries_file(file_path);
            let backup_note = backup
                .as_ref()
                .and_then(|p| p.file_name())
                .map_or_else(String::new, |n| {
                    format!(" (saved to {})", n.to_string_lossy())
                });
            return LoadedLibraries {
                libraries: Vec::new(),
                warnings: vec![format!(
                    "libraries.json could not be read ({err}){backup_note}; starting with an empty library list"
                )],
            };
        }
    };

    let raw_entries = match parse_libraries_payload(&raw) {
        Ok(entries) => entries,
        Err(reason) => {
            let backup = backup_corrupt_libraries_file(file_path);
            let backup_note = backup
                .as_ref()
                .and_then(|p| p.file_name())
                .map_or_else(String::new, |n| {
                    format!(" (saved to {})", n.to_string_lossy())
                });
            return LoadedLibraries {
                libraries: Vec::new(),
                warnings: vec![format!(
                    "libraries.json is corrupted ({reason}){backup_note}; starting with an empty library list"
                )],
            };
        }
    };

    let mut accepted = Vec::with_capacity(raw_entries.len());
    let mut warnings = Vec::new();
    for entry in &raw_entries {
        match validate_loaded_library_entry(entry, &accepted, verify_online) {
            Ok(valid) => accepted.push(valid),
            Err(reason) => warnings.push(format!(
                "ignored invalid library entry '{}': {reason}",
                entry.name
            )),
        }
    }

    LoadedLibraries {
        libraries: accepted,
        warnings,
    }
}

fn save_stored_libraries_atomic(
    file_path: &Path,
    libraries: &[StoredLibrary],
) -> Result<(), String> {
    let payload = PersistedLibrariesFile {
        version: LIBRARIES_SCHEMA_VERSION,
        libraries: libraries.to_vec(),
    };
    let serialized = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("failed to serialize libraries: {e}"))?;
    let tmp_path = file_path.with_extension("json.tmp");
    fs::write(&tmp_path, serialized).map_err(|e| format!("failed to write libraries tmp: {e}"))?;
    fs::rename(&tmp_path, file_path).map_err(|e| format!("failed to commit libraries.json: {e}"))
}

fn rename_dir_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    const MAX_ATTEMPTS: usize = 10;
    const RETRY_DELAY_MS: u64 = 25;
    let mut last_err = None;
    for attempt in 0..MAX_ATTEMPTS {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err)
                if err.kind() == std::io::ErrorKind::PermissionDenied
                    && attempt + 1 < MAX_ATTEMPTS =>
            {
                last_err = Some(err);
                std::thread::sleep(std::time::Duration::from_millis(RETRY_DELAY_MS));
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "directory rename failed after retries",
        )
    }))
}

fn resolve_unique_file_path(dest_dir: &Path, file_name: &str) -> PathBuf {
    let direct = dest_dir.join(file_name);
    if !direct.exists() {
        return direct;
    }
    let path_obj = Path::new(file_name);
    let stem = path_obj
        .file_stem()
        .map_or(file_name, |s| s.to_str().unwrap_or(file_name));
    let ext = path_obj.extension().and_then(|e| e.to_str());
    for n in 2u32..10_000 {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({n}).{e}"),
            _ => format!("{stem} ({n})"),
        };
        let candidate = dest_dir.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    direct
}

fn compute_candidate_content_hash(
    disk_meta: &FolderDiskMeta,
    images: &[StoredImage],
) -> Option<String> {
    let mut per_image_hashes: Vec<[u8; 32]> = Vec::with_capacity(images.len());
    for img in images {
        let abs_path = disk_meta.image_absolute_path(&img.name, img.archive_entry_index);
        verify_regular_file_under_root(&abs_path, &disk_meta.library_root).ok()?;
        let bytes = if let Some(entry_idx) = img.archive_entry_index {
            read_archive_entry_bytes(&abs_path, entry_idx).ok()?
        } else {
            fs::read(&abs_path).ok()?
        };
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        per_image_hashes.push(digest);
    }
    per_image_hashes.sort_unstable();
    let mut folder_hasher = Sha256::new();
    for h in &per_image_hashes {
        folder_hasher.update(h);
    }
    let digest = folder_hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{b:02x}");
    }
    Some(hex)
}

fn compute_dir_stats(root: &Path) -> ThumbnailCacheStats {
    let mut total_bytes: u64 = 0;
    let mut file_count: u64 = 0;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                stack.push(entry.path());
            } else if meta.is_file() {
                total_bytes = total_bytes.saturating_add(meta.len());
                file_count = file_count.saturating_add(1);
            }
        }
    }
    ThumbnailCacheStats {
        total_bytes,
        file_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use std::sync::Mutex;
    use tempfile::tempdir;

    struct QueuePicker {
        picks: Mutex<Vec<Option<PathBuf>>>,
    }

    impl QueuePicker {
        fn new(items: Vec<Option<PathBuf>>) -> Self {
            Self {
                picks: Mutex::new(items),
            }
        }
    }

    impl FolderPicker for QueuePicker {
        fn pick_folder(&self) -> Option<PathBuf> {
            let mut guard = self.picks.lock().expect("picker lock");
            if guard.is_empty() {
                None
            } else {
                guard.remove(0)
            }
        }
    }

    fn write_tiny_png(path: &Path) {
        let img = RgbaImage::from_pixel(32, 48, Rgba([40, 120, 220, 255]));
        DynamicImage::ImageRgba8(img)
            .save_with_format(path, ImageFormat::Png)
            .expect("write png");
    }

    #[test]
    fn indexes_chapters_in_natural_order_warms_thumbnails_and_persists_across_restarts() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let manga_root = workspace.path().join("One Piece");
        let ch2 = manga_root.join("Chapitre 2");
        let ch10 = manga_root.join("Chapitre 10");
        fs::create_dir_all(&ch2).expect("ch2");
        fs::create_dir_all(&ch10).expect("ch10");

        write_tiny_png(&ch10.join("10.png"));
        write_tiny_png(&ch10.join("2.png"));
        write_tiny_png(&ch2.join("1.png"));
        fs::write(ch2.join("notes.txt"), b"ignored non-image").expect("notes");

        let service = CatalogService::new(
            data_dir.clone(),
            Box::new(QueuePicker::new(vec![Some(manga_root.clone()), None])),
        )
        .expect("init catalog");

        let added = service
            .add_library_via_dialog()
            .expect("add library")
            .expect("folder picked");
        assert_eq!(added.library.name, "One Piece");
        assert_eq!(added.library.image_count, 3);
        // Cover thumbnails are warmed asynchronously in a background thread so add_library returns immediately
        assert_eq!(added.thumbnails_warmed, 0);

        // Cancelled dialog returns None without failing
        assert!(service.add_library_via_dialog().expect("cancel").is_none());

        // Natural order on chapters: Root ("") -> Chapitre 2 -> Chapitre 10
        let folders = service
            .list_library_folders(&added.library.id)
            .expect("list folders");
        let rel_paths: Vec<&str> = folders.iter().map(|f| f.relative_path.as_str()).collect();
        assert_eq!(rel_paths, vec!["", "Chapitre 2", "Chapitre 10"]);

        // Natural order on images inside Chapitre 10: 2.png before 10.png
        let ch10_folder = folders
            .iter()
            .find(|f| f.relative_path == "Chapitre 10")
            .expect("ch10 entry");
        let ch10_images = service
            .list_folder_images(&ch10_folder.id)
            .expect("ch10 images");
        let img_names: Vec<&str> = ch10_images.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(img_names, vec!["2.png", "10.png"]);
        assert_eq!(ch10_images[0].width, Some(32));
        assert_eq!(ch10_images[0].height, Some(48));

        // Reloading service from disk restores the persisted library and re-indexes automatically
        let reloaded =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![]))).expect("reload");
        let libs = reloaded.list_libraries();
        assert_eq!(libs.len(), 1);
        assert_eq!(libs[0].id, added.library.id);
        assert_eq!(libs[0].image_count, 3);

        // Removing the library clears it from disk and memory
        let after_remove = reloaded.remove_library(&added.library.id).expect("remove");
        assert!(after_remove.is_empty());
    }

    #[test]
    fn rejects_overlapping_libraries_and_outside_paths() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let parent_lib = workspace.path().join("Collection");
        let nested_lib = parent_lib.join("Nested");
        fs::create_dir_all(&nested_lib).expect("dirs");
        write_tiny_png(&nested_lib.join("01.png"));

        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(parent_lib), Some(nested_lib)])),
        )
        .expect("init");

        assert!(service.add_library_via_dialog().expect("first").is_some());
        let overlap_err = service
            .add_library_via_dialog()
            .expect_err("nested folder must be rejected");
        assert!(overlap_err.contains("overlaps"));

        // Verify confinement helper explicitly rejects paths outside root
        let outside = workspace.path().join("outside.png");
        write_tiny_png(&outside);
        let root_canon = fs::canonicalize(workspace.path().join("Collection")).expect("canon");
        assert_eq!(
            verify_regular_file_under_root(&outside, &root_canon),
            Err(AccessError::Forbidden)
        );
    }

    #[test]
    fn incremental_scan_handles_add_modify_delete_corrupted_index_and_offline_library() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let manga_root = workspace.path().join("Berserk");
        let ch1 = manga_root.join("Tome 1");
        let ch2 = manga_root.join("Tome 2");
        fs::create_dir_all(&ch1).expect("ch1");
        fs::create_dir_all(&ch2).expect("ch2");
        write_tiny_png(&ch1.join("01.png"));
        write_tiny_png(&ch2.join("01.png"));

        let service = CatalogService::new(
            data_dir.clone(),
            Box::new(QueuePicker::new(vec![Some(manga_root.clone())])),
        )
        .expect("init");
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        assert_eq!(added.library.image_count, 2);

        // Unchanged rescan reports changed == false
        let (_summary_same, changed_same) = service
            .rescan_library_with_progress(&added.library.id, |_| {})
            .expect("unchanged rescan");
        assert!(!changed_same);

        // Add a new chapter + add a page in Tome 1 + remove Tome 2
        let ch3 = manga_root.join("Tome 3");
        fs::create_dir_all(&ch3).expect("ch3");
        write_tiny_png(&ch3.join("01.png"));
        write_tiny_png(&ch1.join("02.png"));
        fs::remove_dir_all(&ch2).expect("remove ch2");

        let progress_events = Mutex::new(Vec::new());
        let (summary_inc, changed_inc) = service
            .rescan_library_with_progress(&added.library.id, |ev| {
                progress_events.lock().expect("lock").push(ev);
            })
            .expect("incremental rescan");
        assert!(changed_inc);
        assert_eq!(summary_inc.library.image_count, 3);
        assert!(!progress_events.lock().expect("lock").is_empty());

        let folders = service
            .list_library_folders(&added.library.id)
            .expect("folders");
        let rels: Vec<&str> = folders.iter().map(|f| f.relative_path.as_str()).collect();
        assert_eq!(rels, vec!["", "Tome 1", "Tome 3"]);

        // Corrupt persisted index -> startup succeeds cleanly and background scan rebuilds it
        let idx_path = library_index_path(&data_dir, &added.library.id);
        fs::write(&idx_path, b"corrupted-binary-index").expect("corrupt index");

        let recovered = CatalogService::new(data_dir.clone(), Box::new(QueuePicker::new(vec![])))
            .expect("startup survives corrupted index");
        let done_events = Mutex::new(Vec::new());
        recovered.scan_all_libraries_in_background(
            |_| {},
            |ev| done_events.lock().expect("lock").push(ev),
        );
        let done = done_events.lock().expect("lock");
        assert_eq!(done.len(), 1);
        assert!(done[0].available);
        assert!(done[0].changed);
        assert_eq!(done[0].image_count, 3);
        drop(done);

        // Take library offline -> reload still exposes cached folders in read-only mode
        fs::remove_dir_all(&manga_root).expect("take offline");
        let offline_service = CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![])))
            .expect("startup with offline root");
        let offline_libs = offline_service.list_libraries();
        assert_eq!(offline_libs.len(), 1);
        assert!(!offline_libs[0].available);
        assert_eq!(offline_libs[0].image_count, 3);

        let offline_done = Mutex::new(Vec::new());
        offline_service.scan_all_libraries_in_background(
            |_| {},
            |ev| offline_done.lock().expect("lock").push(ev),
        );
        assert!(!offline_done.lock().expect("lock")[0].available);
        assert_eq!(
            offline_service
                .list_library_folders(&added.library.id)
                .expect("offline folders preserved")
                .len(),
            3
        );
    }

    #[test]
    fn loads_100k_image_persisted_index_under_one_second() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let root_dir = workspace.path().join("HugeLibrary");
        fs::create_dir_all(&root_dir).expect("root");
        let canonical = fs::canonicalize(&root_dir).expect("canon");
        let display_root = strip_verbatim_prefix(&canonical);
        let lib_id = hash_prefixed_id("lib", &display_root);

        let stored = vec![StoredLibrary {
            id: lib_id.clone(),
            name: "HugeLibrary".to_string(),
            canonical_root: canonical,
            display_root,
            added_at_ms: 1_760_000_000_000,
        }];
        fs::create_dir_all(&data_dir).expect("data dir");
        save_stored_libraries_atomic(&data_dir.join(LIBRARIES_FILE_NAME), &stored)
            .expect("save libs");

        let mut dirs = Vec::with_capacity(401);
        dirs.push(PersistedDir {
            folder_id: "fld_root".to_string(),
            name: "HugeLibrary".to_string(),
            relative_path: String::new(),
            dir_modified_ms: 1_760_000_000_000,
            added_at_ms: 1_760_000_000_000,
            images: Vec::new(),
        });
        for d in 0..400usize {
            let mut images = Vec::with_capacity(250);
            for p in 0..250usize {
                images.push(PersistedImage {
                    id: format!("img_{d:03}_{p:03}"),
                    name: format!("{p:04}.webp"),
                    extension: "webp".to_string(),
                    size_bytes: 320_000,
                    modified_ms: 1_760_000_000_000,
                    is_animated_gif: false,
                    gif_checked: true,
                    width: Some(800),
                    height: Some(1200),
                    archive_entry_index: None,
                });
            }
            dirs.push(PersistedDir {
                folder_id: format!("fld_{d:03}"),
                name: format!("Chapter {d}"),
                relative_path: format!("Chapter {d}"),
                dir_modified_ms: 1_760_000_000_000,
                added_at_ms: 1_760_000_000_000,
                images,
            });
        }

        save_library_index_atomic(
            &data_dir,
            &PersistedLibraryIndex {
                library_id: lib_id.clone(),
                dirs,
            },
        )
        .expect("save 100k index");

        let index_size_bytes = fs::metadata(library_index_path(&data_dir, &lib_id))
            .expect("index file meta")
            .len();

        let t0 = Instant::now();
        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![]))).expect("load 100k");
        let elapsed_ms = t0.elapsed().as_millis();
        println!(
            "SHI-18 100k startup load: {elapsed_ms} ms (index size: {:.2} MiB)",
            index_size_bytes as f64 / (1024.0 * 1024.0)
        );

        let libs = service.list_libraries();
        assert_eq!(libs.len(), 1);
        assert_eq!(libs[0].image_count, 100_000);
        assert_eq!(
            service
                .list_library_folders(&lib_id)
                .expect("folders")
                .len(),
            401
        );
        assert!(
            elapsed_ms < 1_000,
            "expected startup load of 100k images < 1000 ms, got {elapsed_ms} ms"
        );
    }

    #[test]
    fn lazily_detects_animated_gif_on_folder_open_and_purges_thumbnails_on_library_removal() {
        use image::{Delay, Frame, codecs::gif::GifEncoder};

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let manga_root = workspace.path().join("GifManga");
        let ch1 = manga_root.join("Ch1");
        fs::create_dir_all(&ch1).expect("ch1");

        let gif_path = ch1.join("01.gif");
        {
            let file = fs::File::create(&gif_path).expect("create gif");
            let mut encoder = GifEncoder::new(file);
            let f1 = Frame::from_parts(
                RgbaImage::from_pixel(32, 32, Rgba([255, 0, 0, 255])),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            let f2 = Frame::from_parts(
                RgbaImage::from_pixel(32, 32, Rgba([0, 255, 0, 255])),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            encoder.encode_frames(vec![f1, f2]).expect("encode gif");
        }

        let service = CatalogService::new(
            data_dir.clone(),
            Box::new(QueuePicker::new(vec![Some(manga_root)])),
        )
        .expect("init");
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let ch1_folder = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Ch1")
            .expect("ch1 folder");

        // Opening the folder triggers lazy exact GIF detection and memoizes it
        let images = service
            .list_folder_images(&ch1_folder.id)
            .expect("list images");
        assert_eq!(images.len(), 1);
        assert!(images[0].is_animated_gif);

        // Generate a thumbnail into the sharded per-library cache
        let rec = service
            .resolve_verified_image(&images[0].id)
            .expect("resolve");
        let lib_cache = library_cache_dir(service.thumbnails_dir(), &rec.library_id);
        let _ = get_or_create_thumbnail(
            &lib_cache,
            &rec.image_id,
            &rec.absolute_path,
            rec.extension,
            rec.size_bytes,
            rec.modified_ms,
        )
        .expect("create thumb");
        assert!(lib_cache.is_dir());

        // Removing the library purges its entire thumbnail cache subdirectory
        service.remove_library(&added.library.id).expect("remove");
        assert!(!lib_cache.exists());
    }

    #[test]
    fn preserves_child_metadata_when_parent_renamed_without_prior_rescan() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("ParentRenameLib");
        let series_dir = lib_root.join("Berserk");
        let ch1_dir = series_dir.join("Ch01");
        fs::create_dir_all(&ch1_dir).expect("mkdir");
        write_tiny_png(&ch1_dir.join("01.png"));
        write_tiny_png(&ch1_dir.join("02.png"));

        let metadata = Arc::new(
            MetadataStore::with_coalesce_interval(&data_dir, std::time::Duration::ZERO)
                .expect("meta"),
        );
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
        )
        .expect("init")
        .with_metadata_store(Arc::clone(&metadata));

        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let series_entry = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Berserk")
            .expect("series");
        let ch1_entry = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Berserk/Ch01")
            .expect("ch1");

        // First read & metadata on child chapter WITHOUT any rescan before renaming parent
        metadata
            .update_progress(&ch1_entry.id, 1, 2)
            .expect("progress");
        metadata.set_favorite(&ch1_entry.id, true).expect("fav");
        metadata
            .set_tags(&ch1_entry.id, vec!["Seinen".to_string()])
            .expect("tags");

        // 1. Rename parent folder inside Shiori -> child metadata must relocate immediately
        service
            .rename_folder(&series_entry.id, "Berserk Deluxe")
            .expect("rename parent");
        let folders_after_rename = service
            .list_library_folders(&added.library.id)
            .expect("folders");
        let ch1_renamed = folders_after_rename
            .iter()
            .find(|f| f.relative_path == "Berserk Deluxe/Ch01")
            .expect("ch1 after parent rename");
        let meta_after_rename = metadata
            .get_folder_metadata(&ch1_renamed.id)
            .expect("child metadata preserved on parent rename");
        assert!(meta_after_rename.favorite);
        assert_eq!(meta_after_rename.tags, vec!["Seinen".to_string()]);
        assert_eq!(
            meta_after_rename
                .progress
                .as_ref()
                .map(|p| p.last_page_index),
            Some(1)
        );

        // 2. Rename parent externally on disk (like Windows Explorer) + rescan -> fingerprint reconciles!
        fs::rename(
            lib_root.join("Berserk Deluxe"),
            lib_root.join("Berserk Archive"),
        )
        .expect("external rename");
        let rescanned = service.rescan_library(&added.library.id).expect("rescan");
        let ch1_ext = rescanned
            .folders
            .iter()
            .find(|f| f.relative_path == "Berserk Archive/Ch01")
            .expect("ch1 after external rename");
        let meta_after_ext = metadata
            .get_folder_metadata(&ch1_ext.id)
            .expect("child metadata preserved on external rename");
        assert!(meta_after_ext.favorite);
        assert_eq!(meta_after_ext.tags, vec!["Seinen".to_string()]);
        assert_eq!(
            meta_after_ext.progress.as_ref().map(|p| p.last_page_index),
            Some(1)
        );
    }

    #[test]
    fn preserves_subtree_metadata_when_moving_folder_across_libraries() {
        struct MoveMockTrash;
        impl TrashHandler for MoveMockTrash {
            fn trash_dir(&self, dir: &Path) -> Result<(), String> {
                fs::remove_dir_all(dir).map_err(|e| e.to_string())
            }
            fn trash_file(&self, file: &Path) -> Result<(), String> {
                fs::remove_file(file).map_err(|e| e.to_string())
            }
        }

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_a_root = workspace.path().join("LibA");
        let lib_b_root = workspace.path().join("LibB");
        let ch1_dir = lib_a_root.join("Vagabond").join("Ch01");
        fs::create_dir_all(&ch1_dir).expect("mkdir a");
        fs::create_dir_all(&lib_b_root).expect("mkdir b");
        write_tiny_png(&ch1_dir.join("01.png"));
        write_tiny_png(&lib_b_root.join("dummy.png"));

        let metadata = Arc::new(
            MetadataStore::with_coalesce_interval(&data_dir, std::time::Duration::ZERO)
                .expect("meta"),
        );
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![
                Some(lib_a_root.clone()),
                Some(lib_b_root.clone()),
            ])),
        )
        .expect("init")
        .with_metadata_store(Arc::clone(&metadata))
        .with_trash_handler(Box::new(MoveMockTrash));

        let lib_a = service
            .add_library_via_dialog()
            .expect("add a")
            .expect("picked a");
        let lib_b = service
            .add_library_via_dialog()
            .expect("add b")
            .expect("picked b");

        let vagabond = lib_a
            .folders
            .iter()
            .find(|f| f.relative_path == "Vagabond")
            .expect("vagabond");
        let ch1 = lib_a
            .folders
            .iter()
            .find(|f| f.relative_path == "Vagabond/Ch01")
            .expect("ch1");
        let lib_b_root_entry = lib_b
            .folders
            .iter()
            .find(|f| f.relative_path.is_empty())
            .expect("lib b root");

        metadata
            .set_favorite(&vagabond.id, true)
            .expect("fav parent");
        metadata
            .update_progress(&ch1.id, 0, 1)
            .expect("progress child");
        metadata
            .set_tags(&ch1.id, vec!["Samurai".to_string()])
            .expect("tags child");

        service
            .copy_or_move_folder(
                &vagabond.id,
                &lib_b_root_entry.id,
                FolderOpMode::Move,
                ConflictPolicy::Rename,
                |_| {},
            )
            .expect("move across libraries");

        let lib_b_folders = service
            .list_library_folders(&lib_b.library.id)
            .expect("lib b folders");
        let moved_parent = lib_b_folders
            .iter()
            .find(|f| f.relative_path == "Vagabond")
            .expect("moved parent");
        let moved_child = lib_b_folders
            .iter()
            .find(|f| f.relative_path == "Vagabond/Ch01")
            .expect("moved child");

        assert!(
            metadata
                .get_folder_metadata(&moved_parent.id)
                .is_some_and(|m| m.favorite)
        );
        let child_meta = metadata
            .get_folder_metadata(&moved_child.id)
            .expect("child meta preserved across libraries");
        assert_eq!(child_meta.tags, vec!["Samurai".to_string()]);
        assert!(child_meta.progress.as_ref().is_some_and(|p| p.completed));
    }

    #[test]
    fn preserves_folder_metadata_when_folder_is_renamed_and_rescanned() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let manga_root = workspace.path().join("RenameTest");
        let ch_old = manga_root.join("Chapitre 1");
        fs::create_dir_all(&ch_old).expect("ch_old");
        write_tiny_png(&ch_old.join("01.png"));
        write_tiny_png(&ch_old.join("02.png"));

        let metadata = Arc::new(
            MetadataStore::with_coalesce_interval(&data_dir, std::time::Duration::ZERO)
                .expect("metadata store"),
        );
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(manga_root.clone())])),
        )
        .expect("init")
        .with_metadata_store(Arc::clone(&metadata));

        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let old_folder = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Chapitre 1")
            .expect("old folder");

        metadata
            .update_progress(&old_folder.id, 1, 2)
            .expect("progress");
        metadata
            .set_favorite(&old_folder.id, true)
            .expect("favorite");
        // Rescan once so fingerprint is bound to old_folder.id
        service
            .rescan_library(&added.library.id)
            .expect("bind fingerprint");

        // Rename folder on disk (simulating Windows Explorer rename) and rescan.
        // Wait for any in-flight background cover warmup and retry transient Windows
        // PermissionDenied locks (e.g. short-lived AV or file handles).
        let ch_new = manga_root.join("Tome 1 - Edition Collector");
        {
            let _warmup_guard = service
                .cache_purge_lock
                .write()
                .expect("cache purge lock poisoned");
            rename_dir_with_retry(&ch_old, &ch_new).expect("rename dir");
        }
        let rescanned = service
            .rescan_library(&added.library.id)
            .expect("rescan after rename");
        let new_folder = rescanned
            .folders
            .iter()
            .find(|f| f.relative_path == "Tome 1 - Edition Collector")
            .expect("new folder");
        assert_ne!(old_folder.id, new_folder.id);

        let recovered = metadata
            .get_folder_metadata(&new_folder.id)
            .expect("metadata reconciled to renamed folder");
        assert!(recovered.favorite);
        assert_eq!(
            recovered.progress.as_ref().map(|p| p.last_page_index),
            Some(1)
        );
    }

    #[test]
    fn renames_copies_moves_exports_and_trashes_folders_safely() {
        struct MockTrash(Mutex<Vec<PathBuf>>);
        impl TrashHandler for MockTrash {
            fn trash_dir(&self, dir: &Path) -> Result<(), String> {
                self.0.lock().expect("lock").push(dir.to_path_buf());
                fs::remove_dir_all(dir).map_err(|e| e.to_string())
            }

            fn trash_file(&self, file: &Path) -> Result<(), String> {
                self.0.lock().expect("lock").push(file.to_path_buf());
                fs::remove_file(file).map_err(|e| e.to_string())
            }
        }

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("MangaOps");
        let ext_dir = workspace.path().join("ExternalExport");
        let series_a = lib_root.join("Series A");
        let series_b = lib_root.join("Series B");
        let ch1 = series_a.join("Ch1");
        fs::create_dir_all(&ch1).expect("ch1");
        fs::create_dir_all(&series_b).expect("series_b");
        fs::create_dir_all(&ext_dir).expect("ext_dir");
        write_tiny_png(&ch1.join("01.png"));
        write_tiny_png(&series_b.join("00.png"));

        let metadata = Arc::new(
            MetadataStore::with_coalesce_interval(&data_dir, std::time::Duration::ZERO)
                .expect("meta"),
        );
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![
                Some(lib_root.clone()),
                Some(ext_dir.clone()),
            ])),
        )
        .expect("init")
        .with_metadata_store(Arc::clone(&metadata))
        .with_trash_handler(Box::new(MockTrash(Mutex::new(Vec::new()))));

        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let ch1_entry = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Series A/Ch1")
            .expect("ch1");
        let series_b_entry = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Series B")
            .expect("series_b");

        // Record favorite on Ch1
        metadata.set_favorite(&ch1_entry.id, true).expect("fav");

        // Rename Ch1 -> Chapitre 01 (metadata preserved)
        let renamed = service
            .rename_folder(&ch1_entry.id, "Chapitre 01")
            .expect("rename");
        assert_eq!(renamed.final_name, "Chapitre 01");
        assert!(
            metadata
                .get_folder_metadata(&renamed.source_folder_id)
                .is_some_and(|m| m.favorite)
        );

        // Cannot move/copy a folder into itself
        assert!(
            service
                .copy_or_move_folder(
                    &renamed.source_folder_id,
                    &renamed.source_folder_id,
                    FolderOpMode::Copy,
                    ConflictPolicy::Rename,
                    |_| {},
                )
                .is_err()
        );

        // Copy Chapitre 01 into Series B, then copy again with ConflictPolicy::Rename -> "Chapitre 01 (2)"
        let copy1 = service
            .copy_or_move_folder(
                &renamed.source_folder_id,
                &series_b_entry.id,
                FolderOpMode::Copy,
                ConflictPolicy::Cancel,
                |_| {},
            )
            .expect("copy1");
        assert_eq!(copy1.final_name, "Chapitre 01");
        assert_eq!(copy1.files_processed, 1);

        let copy2 = service
            .copy_or_move_folder(
                &renamed.source_folder_id,
                &series_b_entry.id,
                FolderOpMode::Copy,
                ConflictPolicy::Rename,
                |_| {},
            )
            .expect("copy2");
        assert_eq!(copy2.final_name, "Chapitre 01 (2)");

        // Export via native picker to external directory
        let exported = service
            .export_folder_via_dialog(
                &renamed.source_folder_id,
                FolderOpMode::Copy,
                ConflictPolicy::Rename,
                |_| {},
            )
            .expect("export")
            .expect("picked");
        assert_eq!(exported.final_name, "Chapitre 01");
        assert!(ext_dir.join("Chapitre 01").join("01.png").exists());

        // Trash the renamed folder
        let trashed = service
            .trash_folder(&renamed.source_folder_id)
            .expect("trash");
        assert_eq!(trashed.operation, "trash");
        assert!(!series_a.join("Chapitre 01").exists());
    }

    #[test]
    fn trashes_archive_entry_via_trash_file() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        struct ArchiveMockTrash(Arc<Mutex<Vec<(String, PathBuf)>>>);
        impl TrashHandler for ArchiveMockTrash {
            fn trash_dir(&self, dir: &Path) -> Result<(), String> {
                self.0
                    .lock()
                    .expect("lock")
                    .push(("dir".to_string(), dir.to_path_buf()));
                fs::remove_dir_all(dir).map_err(|e| e.to_string())
            }

            fn trash_file(&self, file: &Path) -> Result<(), String> {
                self.0
                    .lock()
                    .expect("lock")
                    .push(("file".to_string(), file.to_path_buf()));
                fs::remove_file(file).map_err(|e| e.to_string())
            }
        }

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("MangaArchives");
        fs::create_dir_all(&lib_root).expect("lib_root");

        let cbz_path = lib_root.join("Chapitre 1.cbz");
        let png_bytes = {
            let tmp_png = workspace.path().join("tmp.png");
            write_tiny_png(&tmp_png);
            fs::read(&tmp_png).expect("read png")
        };
        {
            let f = fs::File::create(&cbz_path).expect("create cbz");
            let mut writer = zip::ZipWriter::new(f);
            writer
                .start_file("01.png", SimpleFileOptions::default())
                .expect("start_file");
            writer.write_all(&png_bytes).expect("write_all");
            writer.finish().expect("finish");
        }

        let calls = Arc::new(Mutex::new(Vec::new()));
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
        )
        .expect("init")
        .with_trash_handler(Box::new(ArchiveMockTrash(Arc::clone(&calls))));

        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let cbz_folder = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Chapitre 1.cbz")
            .expect("cbz virtual folder");

        let trashed = service
            .trash_folder(&cbz_folder.id)
            .expect("trash archive folder");
        assert_eq!(trashed.operation, "trash");
        assert_eq!(trashed.final_name, "Chapitre 1.cbz");
        assert_eq!(trashed.files_processed, 1);
        assert!(!cbz_path.exists());

        let recorded = calls.lock().expect("lock");
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].0, "file");
        assert_eq!(
            recorded[0].1,
            fs::canonicalize(&lib_root)
                .expect("canonical root")
                .join("Chapitre 1.cbz")
        );
    }

    #[test]
    fn trashes_selected_images_and_rejects_archive_images() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        struct ImageMockTrash(Arc<Mutex<Vec<PathBuf>>>);
        impl TrashHandler for ImageMockTrash {
            fn trash_dir(&self, dir: &Path) -> Result<(), String> {
                self.0.lock().expect("lock").push(dir.to_path_buf());
                fs::remove_dir_all(dir).map_err(|e| e.to_string())
            }

            fn trash_file(&self, file: &Path) -> Result<(), String> {
                self.0.lock().expect("lock").push(file.to_path_buf());
                fs::remove_file(file).map_err(|e| e.to_string())
            }
        }

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("MangaImages");
        let chapter = lib_root.join("Ch1");
        fs::create_dir_all(&chapter).expect("chapter");
        write_tiny_png(&chapter.join("01.png"));
        write_tiny_png(&chapter.join("02.png"));
        write_tiny_png(&chapter.join("03.png"));

        let cbz_path = lib_root.join("Archive.cbz");
        let png_bytes = fs::read(chapter.join("01.png")).expect("read png");
        {
            let f = fs::File::create(&cbz_path).expect("create cbz");
            let mut writer = zip::ZipWriter::new(f);
            writer
                .start_file("01.png", SimpleFileOptions::default())
                .expect("start_file");
            writer.write_all(&png_bytes).expect("write_all");
            writer.finish().expect("finish");
        }

        let trashed_paths = Arc::new(Mutex::new(Vec::new()));
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
        )
        .expect("init")
        .with_trash_handler(Box::new(ImageMockTrash(Arc::clone(&trashed_paths))));

        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let ch1 = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Ch1")
            .expect("ch1");
        let cbz = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Archive.cbz")
            .expect("cbz");

        let ch1_imgs = service.list_folder_images(&ch1.id).expect("ch1 imgs");
        assert_eq!(ch1_imgs.len(), 3);

        // Trash 2 images at once (with a duplicate id to verify deduplication)
        let res = service
            .trash_images(&[
                ch1_imgs[0].id.clone(),
                ch1_imgs[2].id.clone(),
                ch1_imgs[0].id.clone(),
            ])
            .expect("trash 2 images");
        assert_eq!(res.operation, "trash_images");
        assert_eq!(res.files_processed, 2);
        assert!(!chapter.join("01.png").exists());
        assert!(chapter.join("02.png").exists());
        assert!(!chapter.join("03.png").exists());
        assert_eq!(trashed_paths.lock().expect("lock").len(), 2);

        let remaining = service.list_folder_images(&ch1.id).expect("remaining");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].name, "02.png");

        // Deleting an individual image inside an archive must be rejected cleanly
        let cbz_imgs = service.list_folder_images(&cbz.id).expect("cbz imgs");
        let err = service
            .trash_images(&[cbz_imgs[0].id.clone()])
            .expect_err("archive image delete must fail");
        assert!(err.contains("archive"));
    }

    #[test]
    fn reports_and_clears_thumbnail_cache_stats() {
        let data_dir = tempdir().expect("data dir");
        let service = CatalogService::new(
            data_dir.path().to_path_buf(),
            Box::new(QueuePicker::new(vec![])),
        )
        .expect("catalog init");

        let shard = service.thumbnails_dir().join("lib_demo").join("ab");
        fs::create_dir_all(&shard).expect("create shard");
        fs::write(shard.join("thumb1.jpg"), vec![0u8; 2048]).expect("write thumb1");
        fs::write(shard.join("thumb2.jpg"), vec![0u8; 1024]).expect("write thumb2");

        let stats = service.thumbnail_cache_stats();
        assert_eq!(stats.file_count, 2);
        assert_eq!(stats.total_bytes, 3072);

        let cleared = service.clear_thumbnail_cache().expect("clear cache");
        assert_eq!(cleared, 2);
        let after = service.thumbnail_cache_stats();
        assert_eq!(after.file_count, 0);
        assert_eq!(after.total_bytes, 0);
    }

    #[test]
    fn quick_copies_folder_and_image_with_conflict_renaming() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let manga_root = workspace.path().join("QuickCopyLib");
        let ch1 = manga_root.join("Chapitre 1");
        let quick_dest = workspace.path().join("QuickDest");
        fs::create_dir_all(&ch1).expect("ch1");
        fs::create_dir_all(&quick_dest).expect("quick_dest");
        write_tiny_png(&ch1.join("01.png"));
        write_tiny_png(&ch1.join("02.png"));

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(manga_root)])))
                .expect("init");
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let folder = added
            .folders
            .iter()
            .find(|f| f.name == "Chapitre 1")
            .expect("ch1 entry");

        // Quick-copy folder twice -> without allow_duplicate it reports skipped=true,
        // then with allow_duplicate=true it renames to "Chapitre 1 (2)"
        let r1 = service
            .quick_copy_folder_with_options(&folder.id, &quick_dest, false)
            .expect("quick copy folder 1");
        assert!(!r1.skipped);
        assert_eq!(r1.final_name, "Chapitre 1");
        assert_eq!(r1.files_processed, 2);
        assert!(quick_dest.join("Chapitre 1").join("01.png").exists());

        let r_conflict = service
            .quick_copy_folder_with_options(&folder.id, &quick_dest, false)
            .expect("quick copy conflict check");
        assert!(r_conflict.skipped);
        assert_eq!(r_conflict.final_name, "Chapitre 1");
        assert_eq!(r_conflict.files_processed, 0);
        assert!(!quick_dest.join("Chapitre 1 (2)").exists());

        let r2 = service
            .quick_copy_folder(&folder.id, &quick_dest)
            .expect("quick copy folder 2");
        assert!(!r2.skipped);
        assert_eq!(r2.final_name, "Chapitre 1 (2)");

        // Quick-copy single image twice -> second copy renamed to "01 (2).png"
        let imgs = service.list_folder_images(&folder.id).expect("images");
        let img1 = service
            .quick_copy_image(&imgs[0].id, &quick_dest)
            .expect("quick copy image 1");
        assert_eq!(img1.final_name, "01.png");
        assert!(quick_dest.join("01.png").exists());

        let img2 = service
            .quick_copy_image(&imgs[0].id, &quick_dest)
            .expect("quick copy image 2");
        assert_eq!(img2.final_name, "01 (2).png");
        assert!(quick_dest.join("01 (2).png").exists());
    }

    #[test]
    fn quick_copies_archive_virtual_folder_and_archive_image_without_symlink_error() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let manga_root = workspace.path().join("ArchiveQuickCopyLib");
        let quick_dest = workspace.path().join("QuickDest");
        fs::create_dir_all(&manga_root).expect("manga_root");
        fs::create_dir_all(&quick_dest).expect("quick_dest");

        let cbz_path = manga_root.join("Tome 1.cbz");
        let png_bytes = {
            let tmp_png = workspace.path().join("tmp.png");
            write_tiny_png(&tmp_png);
            fs::read(&tmp_png).expect("read png")
        };
        {
            let f = fs::File::create(&cbz_path).expect("create cbz");
            let mut writer = zip::ZipWriter::new(f);
            writer
                .start_file("page01.png", SimpleFileOptions::default())
                .expect("start_file");
            writer.write_all(&png_bytes).expect("write_all");
            writer.finish().expect("finish");
        }

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(manga_root)])))
                .expect("init");
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let cbz_folder = added
            .folders
            .iter()
            .find(|f| f.relative_path == "Tome 1.cbz")
            .expect("cbz virtual folder");

        // Quick-copy the .cbz virtual folder -> copies the .cbz archive file cleanly
        let r1 = service
            .quick_copy_folder_with_options(&cbz_folder.id, &quick_dest, false)
            .expect("quick copy archive folder");
        assert!(!r1.skipped);
        assert_eq!(r1.final_name, "Tome 1.cbz");
        assert_eq!(r1.files_processed, 1);
        assert!(quick_dest.join("Tome 1.cbz").is_file());

        // Without allow_duplicate, existing archive triggers skipped=true without duplicating
        let r_conflict = service
            .quick_copy_folder_with_options(&cbz_folder.id, &quick_dest, false)
            .expect("quick copy archive conflict");
        assert!(r_conflict.skipped);
        assert_eq!(r_conflict.final_name, "Tome 1.cbz");
        assert!(!quick_dest.join("Tome 1 (2).cbz").exists());

        // Second quick-copy with allow_duplicate renames to "Tome 1 (2).cbz"
        let r2 = service
            .quick_copy_folder(&cbz_folder.id, &quick_dest)
            .expect("quick copy archive folder 2");
        assert!(!r2.skipped);
        assert_eq!(r2.final_name, "Tome 1 (2).cbz");
        assert!(quick_dest.join("Tome 1 (2).cbz").is_file());

        // Quick-copy image inside the .cbz -> extracts the image bytes, not the archive
        let imgs = service
            .list_folder_images(&cbz_folder.id)
            .expect("cbz images");
        let img_res = service
            .quick_copy_image(&imgs[0].id, &quick_dest)
            .expect("quick copy archive image");
        assert_eq!(img_res.final_name, "page01.png");
        assert_eq!(
            fs::read(quick_dest.join("page01.png")).expect("read copied img"),
            png_bytes
        );
    }

    #[cfg(windows)]
    #[test]
    fn ignores_ntfs_junction_during_scan_and_rejects_read_with_forbidden() {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("SafeLibrary");
        let outside_dir = workspace.path().join("OutsideSecret");
        let normal_ch = lib_root.join("Chapitre 1");
        fs::create_dir_all(&normal_ch).expect("normal_ch");
        fs::create_dir_all(&outside_dir).expect("outside_dir");
        write_tiny_png(&normal_ch.join("01.png"));
        write_tiny_png(&outside_dir.join("secret.png"));

        let junction_path = lib_root.join("EscapedJunction");
        let status = Command::new("cmd")
            .creation_flags(0x0800_0000)
            .args([
                "/C",
                "mklink",
                "/J",
                &junction_path.to_string_lossy(),
                &outside_dir.to_string_lossy(),
            ])
            .status()
            .expect("run mklink /J");
        assert!(status.success(), "mklink /J should succeed on Windows");

        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
        )
        .expect("init catalog");
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");

        assert!(
            !added.folders.iter().any(|f| f.name == "EscapedJunction"),
            "NTFS junction must not be indexed"
        );

        let canonical_root = fs::canonicalize(&lib_root).expect("canon root");
        let escaped_file = canonical_root.join("EscapedJunction").join("secret.png");
        assert_eq!(
            verify_regular_file_under_root(&escaped_file, &canonical_root),
            Err(AccessError::Forbidden)
        );
    }

    #[test]
    fn preserves_corrupted_libraries_json_without_overwriting_and_starts_empty() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        fs::create_dir_all(&data_dir).expect("data_dir");
        let libraries_path = data_dir.join(LIBRARIES_FILE_NAME);
        let corrupt_payload = "{ this is not valid json !!!";
        fs::write(&libraries_path, corrupt_payload).expect("write corrupt libraries.json");

        let valid_lib = workspace.path().join("NewManga");
        fs::create_dir_all(&valid_lib).expect("valid_lib");

        let service = CatalogService::new(
            data_dir.clone(),
            Box::new(QueuePicker::new(vec![Some(valid_lib)])),
        )
        .expect("init catalog");

        assert!(service.list_libraries().is_empty());
        assert!(
            !service.startup_warnings().is_empty(),
            "corrupted libraries.json must produce a clear startup warning"
        );
        assert!(!libraries_path.exists());

        let backups: Vec<PathBuf> = fs::read_dir(&data_dir)
            .expect("read_dir")
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("libraries.json.corrupt-"))
            })
            .collect();
        assert_eq!(backups.len(), 1, "corrupt backup must be preserved");
        assert_eq!(
            fs::read_to_string(&backups[0]).expect("read backup"),
            corrupt_payload
        );

        // Adding a new library afterwards must write versioned v2 schema without touching backup
        service.add_library_via_dialog().expect("add new library");
        assert!(backups[0].exists());
        let saved_raw = fs::read_to_string(&libraries_path).expect("read new libraries.json");
        let saved_val: serde_json::Value = serde_json::from_str(&saved_raw).expect("parse v2");
        assert_eq!(saved_val["version"], u64::from(LIBRARIES_SCHEMA_VERSION));
        assert_eq!(saved_val["libraries"].as_array().map(Vec::len), Some(1));
    }

    #[test]
    fn revalidates_libraries_json_on_load_rejecting_drive_root_and_overlap() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        fs::create_dir_all(&data_dir).expect("data_dir");

        let valid_dir = workspace.path().join("ValidLibrary");
        let nested_dir = valid_dir.join("NestedOverlap");
        fs::create_dir_all(&nested_dir).expect("nested_dir");

        let drive_root = if cfg!(windows) {
            PathBuf::from(r"C:\")
        } else {
            PathBuf::from("/")
        };

        let tampered = serde_json::json!({
            "version": 2,
            "libraries": [
                {
                    "id": "lib_forged_id_000000000000",
                    "name": "ForgedName",
                    "canonicalRoot": valid_dir,
                    "displayRoot": "forged",
                    "addedAtMs": 1234
                },
                {
                    "id": "lib_drive_root",
                    "name": "DriveRoot",
                    "canonicalRoot": drive_root,
                    "displayRoot": "C:\\",
                    "addedAtMs": 1235
                },
                {
                    "id": "lib_nested",
                    "name": "NestedOverlap",
                    "canonicalRoot": nested_dir,
                    "displayRoot": "nested",
                    "addedAtMs": 1236
                }
            ]
        });
        fs::write(
            data_dir.join(LIBRARIES_FILE_NAME),
            serde_json::to_string_pretty(&tampered).expect("serialize"),
        )
        .expect("write libraries.json");

        let service = CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![])))
            .expect("init catalog");
        let libs = service.list_libraries();
        assert_eq!(libs.len(), 1, "only the valid library should survive");
        assert_eq!(libs[0].name, "ValidLibrary");
        assert_ne!(
            libs[0].id, "lib_forged_id_000000000000",
            "id must be recomputed from canonical root"
        );
        assert_eq!(
            service.startup_warnings().len(),
            2,
            "drive root and overlapping entry must each be reported"
        );
    }

    #[test]
    fn exposes_folder_added_at_timestamp_in_folder_entry() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("MangaDates");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("01.png"));

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(lib_root)])))
                .expect("init catalog");
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let entry = added
            .folders
            .iter()
            .find(|f| f.name == "Chapitre 1")
            .expect("chapter entry");
        assert!(
            entry.added_at_ms > 0,
            "FolderEntry must expose non-zero added_at_ms"
        );
    }

    #[test]
    fn opens_temporary_session_without_persisting_and_promotes_to_library() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let external_dir = workspace.path().join("OneShotChapter");
        fs::create_dir_all(&external_dir).expect("external dir");
        write_tiny_png(&external_dir.join("01.png"));
        write_tiny_png(&external_dir.join("02.png"));

        let service = CatalogService::new(data_dir.clone(), Box::new(QueuePicker::new(vec![])))
            .expect("init catalog");

        let target = crate::external_open::validate_external_open_arg(
            &external_dir.join("02.png").to_string_lossy(),
        )
        .expect("valid external target");
        let event = service
            .open_external_target(&target)
            .expect("open temporary session");

        assert!(event.is_temporary);
        assert_eq!(event.library_id, TEMP_SESSION_LIBRARY_ID);
        assert_eq!(event.page_index, Some(1));
        assert!(
            service.list_libraries().is_empty(),
            "temporary session must not pollute persisted libraries"
        );
        let images = service
            .list_folder_images(&event.folder_id)
            .expect("list temporary folder images");
        assert_eq!(images.len(), 2);

        // Promote to a permanent library
        let promoted = service
            .promote_temporary_session()
            .expect("promote")
            .expect("summary");
        assert_eq!(promoted.library.name, "OneShotChapter");
        assert_eq!(service.list_libraries().len(), 1);
        assert!(
            service
                .list_library_folders(TEMP_SESSION_LIBRARY_ID)
                .is_err(),
            "temporary session should be cleared after promotion"
        );
    }

    #[test]
    fn initial_progressive_load_returns_first_30_folders_then_completes_in_background() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("BigMangaLib");
        fs::create_dir_all(&lib_root).expect("lib_root");

        for i in 1..=45u32 {
            let ch = lib_root.join(format!("Chapitre {i:02}"));
            fs::create_dir_all(&ch).expect("ch");
            write_tiny_png(&ch.join("01.png"));
        }

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(lib_root)])))
                .expect("init catalog");
        let (initial, has_more) = service
            .add_library_via_dialog_progressive()
            .expect("progressive add")
            .expect("picked");

        assert!(has_more, "45 folders must trigger background continuation");
        // Root + 30 child folders = 31 entries
        assert_eq!(initial.folders.len(), INITIAL_FAST_LOAD_FOLDER_LIMIT + 1);
        assert!(
            initial.folders.iter().any(|f| f.name == "Chapitre 01"),
            "first natural chapters must be included in initial batch"
        );
        assert!(
            initial.folders.iter().any(|f| f.name == "Chapitre 30"),
            "30th natural chapter must be included in initial batch"
        );

        // Background full rescan completes the remaining 15 folders
        let full = service
            .rescan_library(&initial.library.id)
            .expect("background full rescan");
        assert_eq!(full.folders.len(), 46);
        assert!(full.folders.iter().any(|f| f.name == "Chapitre 45"));
    }

    #[test]
    fn opening_single_archive_never_scans_siblings_and_forbids_writes_in_temp_session() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let downloads = workspace.path().join("Downloads");
        let nested = downloads.join("SecretSubfolder");
        fs::create_dir_all(&nested).expect("nested");
        write_tiny_png(&nested.join("secret.png"));

        let png_bytes = {
            let tmp = workspace.path().join("sample.png");
            write_tiny_png(&tmp);
            fs::read(&tmp).expect("read png")
        };

        // Target valid archive + sibling malformed/trapped archive in the same Downloads folder
        let target_cbz = downloads.join("Target.cbz");
        {
            let f = fs::File::create(&target_cbz).expect("create target cbz");
            let mut w = zip::ZipWriter::new(f);
            w.start_file("01.png", SimpleFileOptions::default())
                .expect("start");
            w.write_all(&png_bytes).expect("write");
            w.finish().expect("finish");
        }
        let sibling_cbz = downloads.join("SiblingOther.cbz");
        {
            let f = fs::File::create(&sibling_cbz).expect("create sibling cbz");
            let mut w = zip::ZipWriter::new(f);
            w.start_file("99.png", SimpleFileOptions::default())
                .expect("start");
            w.write_all(&png_bytes).expect("write");
            w.finish().expect("finish");
        }

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![]))).expect("init");
        let ext_target =
            crate::external_open::validate_external_open_arg(&target_cbz.to_string_lossy())
                .expect("valid archive arg");
        let ev = service
            .open_external_target(&ext_target)
            .expect("open single archive");

        assert!(ev.is_temporary);
        let temp_folders = service
            .list_library_folders(TEMP_SESSION_LIBRARY_ID)
            .expect("temp folders");
        assert_eq!(
            temp_folders.len(),
            1,
            "opening a single archive must NEVER scan sibling archives or subfolders"
        );
        assert_eq!(temp_folders[0].name, "Target.cbz");

        // All disk write operations must be rejected in a temporary session
        assert!(
            service.rename_folder(&ev.folder_id, "Renamed").is_err(),
            "rename must be forbidden in temporary session"
        );
        assert!(
            service.trash_folder(&ev.folder_id).is_err(),
            "trash must be forbidden in temporary session"
        );
        assert!(
            service
                .quick_copy_folder(&ev.folder_id, workspace.path())
                .is_err(),
            "quick copy must be forbidden in temporary session"
        );
    }

    #[test]
    fn lazy_dimensions_persist_across_restart() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("MangaDims");
        let chap_dir = lib_root.join("Chapitre 1");
        fs::create_dir_all(&chap_dir).expect("create chap");
        write_tiny_png(&chap_dir.join("001.png"));
        write_tiny_png(&chap_dir.join("002.png"));

        let service = CatalogService::new(
            data_dir.clone(),
            Box::new(QueuePicker::new(vec![Some(lib_root)])),
        )
        .expect("init");
        let summary = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let chap = summary
            .folders
            .iter()
            .find(|f| f.name == "Chapitre 1")
            .expect("chapter folder");

        // First open lazily populates image dimensions and marks the library index dirty
        let images = service
            .list_folder_images(&chap.id)
            .expect("list_folder_images");
        assert_eq!(images.len(), 2);
        assert_eq!(images[0].width, Some(32));
        assert_eq!(images[0].height, Some(48));

        // Flush dirty binary index to disk (also triggered automatically by background flusher & Drop)
        service.flush_dirty_indexes();
        drop(service);

        // Remove source PNGs so any subsequent restart MUST read dimensions from the persisted index
        fs::remove_file(chap_dir.join("001.png")).expect("remove 001");
        fs::remove_file(chap_dir.join("002.png")).expect("remove 002");

        let restarted =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![]))).expect("restart");
        let reloaded = restarted
            .list_folder_images(&chap.id)
            .expect("list after restart");
        assert_eq!(reloaded.len(), 2);
        assert_eq!(
            reloaded[0].width,
            Some(32),
            "width must survive restart via persisted binary index"
        );
        assert_eq!(
            reloaded[0].height,
            Some(48),
            "height must survive restart via persisted binary index"
        );
    }

    #[test]
    fn deferred_startup_and_short_write_lock_on_100k_index() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        fs::create_dir_all(&data_dir).expect("data_dir");
        let lib_root = workspace.path().join("HugeLib");
        fs::create_dir_all(&lib_root).expect("lib_root");
        let canonical_root = fs::canonicalize(&lib_root).expect("canonical");
        let display_root = strip_verbatim_prefix(&canonical_root);
        let lib_id = hash_prefixed_id("lib", &display_root);

        let stored = StoredLibrary {
            id: lib_id.clone(),
            name: "HugeLib".to_string(),
            canonical_root,
            display_root,
            added_at_ms: 1_700_000_000_000,
        };
        save_stored_libraries_atomic(
            &data_dir.join(LIBRARIES_FILE_NAME),
            std::slice::from_ref(&stored),
        )
        .expect("save libraries");

        // Build a synthetic 100,000-image persisted index (1,000 folders x 100 images)
        let mut dirs = Vec::with_capacity(1_001);
        dirs.push(PersistedDir {
            folder_id: hash_prefixed_id("fld", &format!("{lib_id}:")),
            name: "HugeLib".to_string(),
            relative_path: String::new(),
            dir_modified_ms: 1_700_000_000_000,
            added_at_ms: 1_700_000_000_000,
            images: Vec::new(),
        });
        let mut sample_image_id = String::new();
        for f_idx in 0..1_000usize {
            let rel = format!("Series {:03}/Chapter {:04}", f_idx / 20, f_idx);
            let fid = hash_prefixed_id("fld", &format!("{lib_id}:{rel}"));
            let mut imgs = Vec::with_capacity(100);
            for i_idx in 0..100usize {
                let name = format!("page_{i_idx:03}.jpg");
                let iid = format!("img_{f_idx:012x}{i_idx:012x}");
                if f_idx == 500 && i_idx == 42 {
                    sample_image_id.clone_from(&iid);
                }
                imgs.push(PersistedImage {
                    id: iid,
                    name,
                    extension: "jpg".to_string(),
                    size_bytes: 250_000,
                    modified_ms: 1_700_000_000_000,
                    is_animated_gif: false,
                    gif_checked: true,
                    width: Some(1200),
                    height: Some(1800),
                    archive_entry_index: None,
                });
            }
            dirs.push(PersistedDir {
                folder_id: fid,
                name: format!("Chapter {f_idx:04}"),
                relative_path: rel,
                dir_modified_ms: 1_700_000_000_000,
                added_at_ms: 1_700_000_000_000,
                images: imgs,
            });
        }
        save_library_index_atomic(
            &data_dir,
            &PersistedLibraryIndex {
                library_id: lib_id.clone(),
                dirs,
            },
        )
        .expect("save 100k index");

        // 1. Deferred startup must return near-instantly before window display
        let t_deferred = Instant::now();
        let svc = CatalogService::new_deferred(data_dir, Box::new(QueuePicker::new(vec![])))
            .expect("new_deferred");
        let deferred_ms = t_deferred.elapsed().as_millis();
        assert!(
            deferred_ms < 250,
            "deferred startup on 100k index took {deferred_ms}ms (expected < 250ms)"
        );

        // 2. Background hydration loads all 100,000 images and emits ScanDoneEvent
        let hydrated_images = Arc::new(AtomicUsize::new(0));
        let hydrated_ref = Arc::clone(&hydrated_images);
        let t_hydrate = Instant::now();
        svc.hydrate_persisted_indexes(move |ev| {
            hydrated_ref.store(ev.image_count, Ordering::Relaxed);
        });
        let hydrate_ms = t_hydrate.elapsed().as_millis();
        assert_eq!(hydrated_images.load(Ordering::Relaxed), 100_000);

        // 3. Cached image resolution after hydration is sub-millisecond
        let t_lookup = Instant::now();
        let rec = svc
            .resolve_cached_image_meta(&sample_image_id)
            .expect("resolve 100k image");
        let lookup_us = t_lookup.elapsed().as_micros();
        assert_eq!(rec.image_id, sample_image_id);
        eprintln!(
            "[SHI-54 100k benchmark] new_deferred={deferred_ms}ms, hydrate_100k={hydrate_ms}ms, lookup={lookup_us}us"
        );
    }

    #[test]
    fn scan_caps_deep_directory_tree_without_stack_overflow() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("DeepLib");
        fs::create_dir_all(&lib_root).expect("lib_root");

        // Build a 100-level deep directory chain (> MAX_SCAN_DEPTH = 64) using \\?\ verbatim path on Windows
        let mut cursor = fs::canonicalize(&lib_root).expect("canonical");
        for level in 0..100usize {
            cursor.push(format!("d{level}"));
            fs::create_dir(&cursor).expect("create nested dir");
            if level == 0 || level == 80 {
                write_tiny_png(&cursor.join("page.png"));
            }
        }

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(lib_root)])))
                .expect("init");
        let summary = service
            .add_library_via_dialog()
            .expect("scan deep tree cleanly")
            .expect("picked");
        // Level 0 is indexed, level 80 (> MAX_SCAN_DEPTH) is safely skipped without stack overflow
        assert!(summary.folders.len() <= MAX_SCAN_DEPTH);
        assert_eq!(summary.library.image_count, 1);
    }

    #[test]
    fn find_duplicate_folders_matches_folder_and_cbz_and_ignores_same_size_different_content() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("DupLib");
        let ch1 = lib_root.join("Chapter 1");
        let ch1_copy = lib_root.join("Chapter 1 Copy");
        let ch_diff = lib_root.join("Chapter Different");
        fs::create_dir_all(&ch1).expect("ch1");
        fs::create_dir_all(&ch1_copy).expect("ch1_copy");
        fs::create_dir_all(&ch_diff).expect("ch_diff");

        let p1 = ch1.join("001.png");
        let p2 = ch1.join("002.png");
        write_tiny_png(&p1);
        write_tiny_png(&p2);
        let p1_bytes = fs::read(&p1).expect("p1 bytes");
        let p2_bytes = fs::read(&p2).expect("p2 bytes");

        // Exact copy under another folder name
        fs::write(ch1_copy.join("page_a.png"), &p1_bytes).expect("copy p1");
        fs::write(ch1_copy.join("page_b.png"), &p2_bytes).expect("copy p2");

        // Same content packaged as a CBZ archive
        let cbz_path = lib_root.join("Chapter 1.cbz");
        {
            let file = fs::File::create(&cbz_path).expect("cbz");
            let mut zip = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zip.start_file("001.png", opts).expect("entry1");
            std::io::Write::write_all(&mut zip, &p1_bytes).expect("write1");
            zip.start_file("002.png", opts).expect("entry2");
            std::io::Write::write_all(&mut zip, &p2_bytes).expect("write2");
            zip.finish().expect("finish zip");
        }

        // Different content with the exact same byte length (must NOT be flagged as duplicate)
        let mut altered = p1_bytes.clone();
        if let Some(last) = altered.last_mut() {
            *last ^= 0xFF;
        }
        fs::write(ch_diff.join("001.png"), &altered).expect("diff p1");
        fs::write(ch_diff.join("002.png"), &p2_bytes).expect("diff p2");

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(lib_root)])))
                .expect("init");
        let summary = service
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");

        let groups = service.find_duplicate_folders(Some(&summary.library.id));
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].image_count, 2);
        assert_eq!(groups[0].items.len(), 3);
        let names: Vec<&str> = groups[0].items.iter().map(|i| i.name.as_str()).collect();
        assert!(names.contains(&"Chapter 1"));
        assert!(names.contains(&"Chapter 1 Copy"));
        assert!(names.contains(&"Chapter 1.cbz"));
        assert!(groups[0].items.iter().any(|i| i.is_archive));
        assert!(groups[0].items.iter().any(|i| !i.is_archive));
    }

    #[test]
    fn convert_folder_to_cbz_and_extract_preserves_order_and_metadata() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("ConvertLib");
        let ch_dir = lib_root.join("Chapter 1");
        let out_dir = lib_root.join("Converted");
        fs::create_dir_all(&ch_dir).expect("ch_dir");
        fs::create_dir_all(&out_dir).expect("out_dir");

        write_tiny_png(&ch_dir.join("page_2.png"));
        write_tiny_png(&ch_dir.join("page_10.png"));
        write_tiny_png(&ch_dir.join("page_1.png"));

        let metadata = Arc::new(MetadataStore::new(&data_dir).expect("metadata"));
        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![
                Some(lib_root.clone()),
                Some(out_dir.clone()),
                Some(out_dir.clone()),
            ])),
        )
        .expect("init")
        .with_metadata_store(Arc::clone(&metadata));

        let summary = service
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let ch_folder = summary
            .folders
            .iter()
            .find(|f| f.name == "Chapter 1")
            .expect("chapter folder");

        // Record reading progress and tags on the original folder
        metadata
            .update_progress(&ch_folder.id, 1, 3)
            .expect("set progress");
        metadata
            .set_tags(
                &ch_folder.id,
                vec!["action".to_string(), "favori".to_string()],
            )
            .expect("set tags");

        // 1. Convert folder -> CBZ
        let cbz_res = service
            .convert_folder_to_cbz_via_dialog(&ch_folder.id)
            .expect("convert to cbz")
            .expect("confirmed");
        assert_eq!(cbz_res.files_processed, 3);
        assert_eq!(cbz_res.final_name, "Chapter 1.cbz");
        let cbz_folder_id = cbz_res.source_folder_id;
        assert_ne!(cbz_folder_id, ch_folder.id);

        let cbz_images = service
            .list_folder_images(&cbz_folder_id)
            .expect("list cbz images");
        let names: Vec<&str> = cbz_images.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, vec!["page_1.png", "page_2.png", "page_10.png"]);

        let cbz_meta = metadata
            .get_folder_metadata(&cbz_folder_id)
            .expect("cloned cbz metadata");
        assert_eq!(
            cbz_meta.progress.as_ref().map(|p| p.last_page_index),
            Some(1)
        );
        assert_eq!(
            cbz_meta.tags,
            vec!["action".to_string(), "favori".to_string()]
        );

        // 2. Extract CBZ -> folder
        let ext_res = service
            .extract_archive_folder_via_dialog(&cbz_folder_id)
            .expect("extract cbz")
            .expect("confirmed");
        assert_eq!(ext_res.files_processed, 3);
        let ext_folder_id = ext_res.source_folder_id;
        assert_ne!(ext_folder_id, cbz_folder_id);
        let ext_images = service
            .list_folder_images(&ext_folder_id)
            .expect("list extracted images");
        let ext_names: Vec<&str> = ext_images.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(ext_names, vec!["page_1.png", "page_2.png", "page_10.png"]);

        let ext_meta = metadata
            .get_folder_metadata(&ext_folder_id)
            .expect("cloned extracted metadata");
        assert_eq!(
            ext_meta.progress.as_ref().map(|p| p.last_page_index),
            Some(1)
        );
        assert_eq!(
            ext_meta.tags,
            vec!["action".to_string(), "favori".to_string()]
        );
    }

    #[test]
    fn custom_cover_persists_across_rescan_and_full_restart() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("CoverLib");
        let ch_dir = lib_root.join("Series A").join("Chapter 1");
        fs::create_dir_all(&ch_dir).expect("ch_dir");
        write_tiny_png(&ch_dir.join("001.png"));
        write_tiny_png(&ch_dir.join("002.png"));
        write_tiny_png(&ch_dir.join("003.png"));

        let metadata = Arc::new(MetadataStore::new(&data_dir).expect("metadata"));
        let service = CatalogService::new(
            data_dir.clone(),
            Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
        )
        .expect("init")
        .with_metadata_store(Arc::clone(&metadata));

        let summary = service
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let ch_folder = summary
            .folders
            .iter()
            .find(|f| f.name == "Chapter 1")
            .expect("chapter");
        let images = service
            .list_folder_images(&ch_folder.id)
            .expect("list images");
        assert_eq!(images.len(), 3);
        let third_page_id = images[2].id.clone();

        // Set 3rd page as custom cover
        metadata
            .set_custom_cover(&ch_folder.id, Some(third_page_id.clone()))
            .expect("set custom cover");

        // Survives rescan
        let _ = service.rescan_library(&summary.library.id).expect("rescan");
        let after_rescan = service
            .list_library_folders(&summary.library.id)
            .expect("list after rescan");
        let ch_after_rescan = after_rescan
            .iter()
            .find(|f| f.id == ch_folder.id)
            .expect("chapter after rescan");
        assert_eq!(
            ch_after_rescan.cover_image_id.as_deref(),
            Some(third_page_id.as_str())
        );

        // Survives full restart (brand-new MetadataStore + CatalogService instances)
        drop(service);
        drop(metadata);
        let reloaded_metadata = Arc::new(MetadataStore::new(&data_dir).expect("reload metadata"));
        let reloaded_service = CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![])))
            .expect("reload catalog")
            .with_metadata_store(Arc::clone(&reloaded_metadata));
        let after_restart = reloaded_service
            .list_library_folders(&summary.library.id)
            .expect("list after restart");
        let ch_after_restart = after_restart
            .iter()
            .find(|f| f.id == ch_folder.id)
            .expect("chapter after restart");
        assert_eq!(
            ch_after_restart.cover_image_id.as_deref(),
            Some(third_page_id.as_str())
        );
    }

    #[test]
    fn list_folder_images_with_progress_emits_batched_counts_up_to_total() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("ProgLib");
        let ch_dir = lib_root.join("BigChapter");
        fs::create_dir_all(&ch_dir).expect("ch_dir");
        for i in 1..=20 {
            write_tiny_png(&ch_dir.join(format!("{i:03}.png")));
        }

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(lib_root)])))
                .expect("init");
        let summary = service
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let ch_folder = summary
            .folders
            .iter()
            .find(|f| f.name == "BigChapter")
            .expect("BigChapter");

        let events = Mutex::new(Vec::<FolderLoadProgressEvent>::new());
        let imgs = service
            .list_folder_images_with_progress(&ch_folder.id, |ev| {
                events.lock().expect("lock").push(ev);
            })
            .expect("list images");
        assert_eq!(imgs.len(), 20);
        let recorded = events.lock().expect("lock");
        assert!(!recorded.is_empty());
        assert!(
            recorded
                .iter()
                .all(|e| e.folder_id == ch_folder.id && e.total == 20)
        );
        assert!(recorded.iter().any(|e| e.loaded == 20));
    }

    #[test]
    fn detects_in_place_replaced_image_even_when_dir_mtime_is_unchanged() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("ReplaceLib");
        let ch_dir = lib_root.join("Chapter 1");
        fs::create_dir_all(&ch_dir).expect("ch_dir");
        let page_path = ch_dir.join("001.png");
        write_tiny_png(&page_path);

        let service =
            CatalogService::new(data_dir, Box::new(QueuePicker::new(vec![Some(lib_root)])))
                .expect("init");
        let summary = service
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let lib_id = summary.library.id.clone();
        let ch_folder = summary
            .folders
            .iter()
            .find(|f| f.name == "Chapter 1")
            .expect("Chapter 1");

        let before = service.list_folder_images(&ch_folder.id).expect("before");
        assert_eq!(before.len(), 1);
        let original_size = before[0].size_bytes;

        // Overwrite the exact same file in place with a larger PNG (NTFS does not bump dir mtime)
        let bigger = image::RgbImage::from_fn(32, 32, |x, y| {
            image::Rgb([(x * 7) as u8, (y * 9) as u8, ((x + y) * 3) as u8])
        });
        bigger.save(&page_path).expect("overwrite 001.png");
        let expected_size = fs::metadata(&page_path).expect("meta").len();
        assert_ne!(expected_size, original_size);

        let (_rescan, changed) = service
            .rescan_library_with_progress(&lib_id, |_| {})
            .expect("rescan");
        assert!(
            changed,
            "in-place image replacement must be detected as a content change"
        );

        let after = service.list_folder_images(&ch_folder.id).expect("after");
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].size_bytes, expected_size);
    }

    #[test]
    fn concurrent_scans_are_serialized_and_removed_library_is_never_resurrected() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("ConcurrentLib");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("001.png"));

        let service = Arc::new(
            CatalogService::new(
                data_dir.clone(),
                Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
            )
            .expect("init"),
        );
        let added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let lib_id = added.library.id.clone();

        // Add Chapitre 2 and launch two concurrent rescans -> both serialize cleanly
        let ch2 = lib_root.join("Chapitre 2");
        fs::create_dir_all(&ch2).expect("ch2");
        write_tiny_png(&ch2.join("001.png"));

        let s1 = Arc::clone(&service);
        let id1 = lib_id.clone();
        let h1 = std::thread::spawn(move || s1.rescan_library(&id1));
        let s2 = Arc::clone(&service);
        let id2 = lib_id.clone();
        let h2 = std::thread::spawn(move || s2.rescan_library(&id2));
        h1.join().expect("join 1").expect("scan 1");
        h2.join().expect("join 2").expect("scan 2");

        let folders = service.list_library_folders(&lib_id).expect("folders");
        assert!(folders.iter().any(|f| f.name == "Chapitre 2"));

        // Remove the library while a scan is about to commit -> must NOT resurrect ghost folders or index
        let stored_snapshot = StoredLibrary {
            id: lib_id.clone(),
            name: added.library.name.clone(),
            canonical_root: fs::canonicalize(&lib_root).expect("canon"),
            display_root: lib_root.to_string_lossy().into_owned(),
            added_at_ms: added.library.added_at_ms,
        };
        service.remove_library(&lib_id).expect("remove library");
        assert!(
            service
                .scan_stored_library_with_progress(&stored_snapshot, false, &|_| {})
                .is_err()
        );
        assert!(service.list_libraries().is_empty());
        assert!(!library_index_path(&data_dir, &lib_id).exists());
    }

    #[test]
    fn external_open_uses_distinct_ids_scans_all_subfolders_and_rescans_registered_lib() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");

        // 1. Two distinct external folders must get distinct folder IDs (no mixed progress)
        let ext_a = workspace.path().join("ExtA");
        let ext_b = workspace.path().join("ExtB");
        fs::create_dir_all(&ext_a).expect("ext_a");
        fs::create_dir_all(&ext_b).expect("ext_b");
        write_tiny_png(&ext_a.join("01.png"));
        write_tiny_png(&ext_b.join("01.png"));

        // 2. External folder with 35 subfolders (> 30) must expose all 35 subfolders
        let ext_many = workspace.path().join("ExtMany");
        for i in 1..=35 {
            let sub = ext_many.join(format!("Ch_{i:02}"));
            fs::create_dir_all(&sub).expect("sub");
            write_tiny_png(&sub.join("01.png"));
        }

        // 3. Registered library where a new folder is created after initial scan
        let lib_root = workspace.path().join("RegLib");
        let existing_ch = lib_root.join("OldChapter");
        fs::create_dir_all(&existing_ch).expect("old");
        write_tiny_png(&existing_ch.join("01.png"));

        let service = CatalogService::new(
            data_dir,
            Box::new(QueuePicker::new(vec![Some(lib_root.clone())])),
        )
        .expect("init");
        let _added = service
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");

        let ev_a = service
            .open_external_target(
                &crate::external_open::validate_external_open_arg(&ext_a.to_string_lossy())
                    .expect("valid A"),
            )
            .expect("open A");
        let ev_b = service
            .open_external_target(
                &crate::external_open::validate_external_open_arg(&ext_b.to_string_lossy())
                    .expect("valid B"),
            )
            .expect("open B");
        assert_ne!(
            ev_a.folder_id, ev_b.folder_id,
            "two distinct external folders must never share the same folder_id"
        );

        let ev_many = service
            .open_external_target(
                &crate::external_open::validate_external_open_arg(&ext_many.to_string_lossy())
                    .expect("valid many"),
            )
            .expect("open many");
        let many_folders = service
            .list_library_folders(&ev_many.library_id)
            .expect("many folders");
        assert_eq!(
            many_folders.len(),
            36,
            "root + all 35 subfolders must be indexed without truncation at 30"
        );

        // Create a brand-new folder inside the registered library without rescanning
        let new_ch = lib_root.join("BrandNewChapter");
        fs::create_dir_all(&new_ch).expect("new_ch");
        write_tiny_png(&new_ch.join("01.png"));

        let ev_reg = service
            .open_external_target(
                &crate::external_open::validate_external_open_arg(&new_ch.to_string_lossy())
                    .expect("valid new_ch"),
            )
            .expect("open new_ch in registered library");
        assert!(!ev_reg.is_temporary);
        assert_eq!(ev_reg.display_name, "BrandNewChapter");
    }

    #[test]
    fn snapshot_returns_immediately_and_background_enrichment_marks_unreadable_files_checked() {
        let data = tempdir().expect("data dir");
        let root = tempdir().expect("root dir");
        let ch = root.path().join("Ch1");
        fs::create_dir_all(&ch).expect("mkdir");
        write_tiny_png(&ch.join("01.png"));
        fs::write(ch.join("02.png"), b"not a valid png header").expect("corrupt png");

        let service = CatalogService::new(
            data.path().to_path_buf(),
            Box::new(QueuePicker::new(vec![Some(root.path().to_path_buf())])),
        )
        .expect("service");
        let summary = service
            .add_library_via_dialog()
            .expect("add lib")
            .expect("summary");
        let ch_folder = summary
            .folders
            .iter()
            .find(|f| f.name == "Ch1")
            .expect("Ch1 folder");

        // 1. Snapshot returns immediately with dimensions not yet read
        let (snap, needs_enrich) = service
            .list_folder_images_snapshot(&ch_folder.id)
            .expect("snapshot");
        assert_eq!(snap.len(), 2);
        assert!(needs_enrich);
        assert_eq!(snap[0].width, None);

        // 2. Background enrichment populates valid image dimensions and marks unreadable file checked
        let batches = Mutex::new(Vec::new());
        service.enrich_folder_images_in_background(&ch_folder.id, |ev| {
            batches.lock().expect("lock").push(ev);
        });
        let collected = batches.lock().expect("lock");
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0].updates.len(), 1);
        assert!(collected[0].updates[0].width.is_some());

        // 3. Second snapshot reports needs_enrichment == false (unreadable 02.png is NOT re-read)
        let (snap2, needs_enrich2) = service
            .list_folder_images_snapshot(&ch_folder.id)
            .expect("snapshot2");
        assert!(!needs_enrich2);
        assert!(snap2[0].width.is_some());
        assert_eq!(snap2[1].width, None);
    }

    #[test]
    fn verify_dir_chain_once_reduces_symlink_metadata_calls() {
        let root = tempdir().expect("root");
        let deep = root.path().join("a").join("b").join("c");
        fs::create_dir_all(&deep).expect("mkdir");
        let files: Vec<PathBuf> = (0..10)
            .map(|i| {
                let p = deep.join(format!("{i:02}.png"));
                write_tiny_png(&p);
                p
            })
            .collect();

        // Single-file check: root + 3 dirs + file = 5 calls (no double final stat)
        SYMLINK_METADATA_CALLS.store(0, Ordering::Relaxed);
        verify_regular_file_under_root(&files[0], root.path()).expect("valid");
        let single_calls = SYMLINK_METADATA_CALLS.load(Ordering::Relaxed);
        assert_eq!(single_calls, 5);

        // Batch check: verify dir chain once (4 calls) + 1 call per file (10) = 14 calls total
        // instead of 10 * 5 = 50 calls.
        SYMLINK_METADATA_CALLS.store(0, Ordering::Relaxed);
        verify_dir_chain_under_root(&deep, root.path()).expect("dir chain");
        for f in &files {
            verify_regular_file_in_verified_dir(f, &deep).expect("file");
        }
        let batch_calls = SYMLINK_METADATA_CALLS.load(Ordering::Relaxed);
        assert_eq!(batch_calls, 14);
    }

    #[test]
    fn detect_missing_page_numbers_finds_gaps_and_ignores_bonus_or_random_ids() {
        // Basic gap: pages 1, 2, 4, 5 -> missing 3
        assert_eq!(
            detect_missing_page_numbers(&["001.jpg", "002.jpg", "004.jpg", "005.jpg"]),
            vec![3]
        );
        // Ignores cover/credits/bonus/fractional pages and handles split 002a/002b
        assert_eq!(
            detect_missing_page_numbers(&[
                "cover.jpg",
                "001.png",
                "002a.png",
                "002b.png",
                "002.5.png",
                "004 [Team].png",
                "credits.png",
            ]),
            vec![3]
        );
        // Complete sequence -> empty
        assert!(detect_missing_page_numbers(&["p01.webp", "p02.webp", "p03.webp"]).is_empty());
        // Random/sparse IDs or timestamps -> empty (no false positives)
        assert!(detect_missing_page_numbers(&["img_20261201.jpg", "img_20261229.jpg"]).is_empty());
        assert!(
            detect_missing_page_numbers(&["art_1.png", "art_50.png", "art_120.png"]).is_empty()
        );
    }

    #[test]
    fn select_smart_cover_prefers_cover_folder_and_skips_tiny_or_credits() {
        let make_img = |name: &str, size_bytes: u64| StoredImage {
            id: CompactImageId::from_hash_input(name),
            name: Box::from(name),
            extension: "jpg",
            size_bytes,
            modified_ms: 0,
            is_animated_gif: false,
            gif_checked: true,
            dims_checked: false,
            width: None,
            height: None,
            archive_entry_index: None,
        };

        // Prefers explicit cover.* / folder.* over numbered pages
        let with_cover = vec![
            make_img("001.jpg", 120_000),
            make_img("002.jpg", 130_000),
            make_img("cover.jpg", 95_000),
        ];
        assert_eq!(
            select_smart_cover_image(&with_cover).map(|i| i.name.as_ref()),
            Some("cover.jpg")
        );

        let with_folder = vec![make_img("001.jpg", 120_000), make_img("folder.png", 80_000)];
        assert_eq!(
            select_smart_cover_image(&with_folder).map(|i| i.name.as_ref()),
            Some("folder.png")
        );

        // Skips credits and tiny (<10 KiB) blank pages when substantial pages exist
        let with_credits_and_blank = vec![
            make_img("000_credits.jpg", 45_000),
            make_img("001_blank.jpg", 2_048),
            make_img("002.jpg", 1_500),
            make_img("003.jpg", 150_000),
        ];
        assert_eq!(
            select_smart_cover_image(&with_credits_and_blank).map(|i| i.name.as_ref()),
            Some("003.jpg")
        );

        // Tiny-only fixtures fall back gracefully to the first non-credits image
        let tiny_only = vec![make_img("a.png", 68), make_img("b.png", 68)];
        assert_eq!(
            select_smart_cover_image(&tiny_only).map(|i| i.name.as_ref()),
            Some("a.png")
        );

        // Credits-only folder falls back to first image rather than None
        let credits_only = vec![make_img("credits.jpg", 50_000)];
        assert_eq!(
            select_smart_cover_image(&credits_only).map(|i| i.name.as_ref()),
            Some("credits.jpg")
        );
    }
}
