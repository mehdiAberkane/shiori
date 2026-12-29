#[cfg(test)]
use std::cell::Cell;
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::Read;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::natural_sort::natural_cmp;

/// Maximum number of entries inspected inside a single archive.
pub const MAX_ARCHIVE_ENTRIES: usize = 10_000;
/// Maximum uncompressed size of a single image entry (64 MiB).
pub const MAX_ENTRY_UNCOMPRESSED_BYTES: u64 = 64 * 1024 * 1024;
/// Maximum cumulative uncompressed size across all entries in one archive (2 GiB).
pub const MAX_ARCHIVE_TOTAL_UNCOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Maximum allowed decompression ratio (`uncompressed / compressed`) for entries >= 1 MiB.
pub const MAX_COMPRESSION_RATIO: u64 = 100;
const RATIO_CHECK_MIN_UNCOMPRESSED_BYTES: u64 = 1024 * 1024;
/// Maximum total memory retained by the bounded in-memory `.7z` solid-block cache (128 MiB).
pub const SOLID_CACHE_MAX_BYTES: usize = 128 * 1024 * 1024;
/// Maximum number of `.7z` archives retained concurrently in the solid cache.
pub const SOLID_CACHE_MAX_ARCHIVES: usize = 2;
/// Maximum number of `.cbz`/`.zip` archives kept in the LRU handle pool (SHI-60, SHI-143).
pub const MAX_OPEN_ZIP_ARCHIVES: usize = 24;
/// Maximum number of concurrent pooled handles kept per `.cbz`/`.zip` archive (SHI-143).
pub const MAX_ZIP_HANDLES_PER_ARCHIVE: usize = 4;
/// Short TTL for cached `fs::metadata` results on open archives to avoid repeated `stat()`
/// syscalls on every page during sequential reading or thumbnail bursts (SHI-143).
const ARCHIVE_STAT_CACHE_TTL: Duration = Duration::from_secs(2);
const EARLY_STOP_SENTINEL: &str = "__shiori_7z_early_stop__";
#[cfg(test)]
thread_local! {
    static SEVENZ_DECOMPRESS_PASSES: Cell<usize> = const { Cell::new(0) };
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveImageEntry {
    pub entry_index: usize,
    pub display_name: String,
    pub internal_name: String,
    pub extension: &'static str,
    pub uncompressed_bytes: u64,
}

/// Returns `true` for supported comic/image archive extensions (`.cbz`, `.zip`, `.7z`, `.cb7`).
#[must_use]
pub fn is_supported_archive_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "cbz" | "zip" | "7z" | "cb7"
    )
}

fn is_sevenz_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "7z" | "cb7"))
}

fn is_nested_archive_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "cbz" | "zip" | "cbr" | "rar" | "7z" | "tar" | "gz"
    )
}

fn static_image_extension(ext_lower: &str) -> Option<&'static str> {
    match ext_lower {
        "png" => Some("png"),
        "jpg" => Some("jpg"),
        "jpeg" => Some("jpeg"),
        "webp" => Some("webp"),
        "avif" => Some("avif"),
        "gif" => Some("gif"),
        _ => None,
    }
}

/// Strict Zip Slip and path-safety validator for archive entry names.
///
/// Archive entry names are never used as filesystem paths, but we still reject
/// traversal components (`..`), absolute paths, Windows drive prefixes, NUL bytes,
/// and macOS `__MACOSX` resource forks.
#[must_use]
pub fn is_safe_archive_entry_name(name: &str) -> bool {
    if name.is_empty() || name.contains('\0') {
        return false;
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return false;
    }
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return false;
    }
    for segment in name.split(['/', '\\']) {
        if segment == ".." || segment == "__MACOSX" || segment.contains(':') {
            return false;
        }
    }
    true
}

/// Sanitizes an archive entry leaf filename for safe flat output on Windows (SHI-103).
/// Rejects drive prefixes (`D:page.png`), NTFS alternate data streams (`name:stream.png`),
/// Windows reserved device names (`NUL.png`, `COM1.png`), path separators, and control chars.
#[must_use]
pub fn sanitize_archive_output_filename(raw_name: &str, fallback_ext: &str) -> String {
    let raw_leaf = raw_name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if !raw_leaf.is_empty()
        && crate::folder_ops::validate_folder_name(raw_leaf).is_ok()
        && is_safe_archive_entry_name(raw_leaf)
    {
        raw_leaf.to_string()
    } else {
        let safe_ext = fallback_ext
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .collect::<String>();
        if safe_ext.is_empty() {
            "page.png".to_string()
        } else {
            format!("page.{safe_ext}")
        }
    }
}

/// Validates compression ratio and per-entry size bounds to defeat zip bombs.
///
/// # Errors
///
/// Returns an error if the entry exceeds size or compression-ratio limits.
pub fn validate_entry_bounds(uncompressed: u64, compressed: u64) -> Result<(), String> {
    if uncompressed > MAX_ENTRY_UNCOMPRESSED_BYTES {
        return Err(format!(
            "archive entry exceeds maximum allowed size ({uncompressed} > {MAX_ENTRY_UNCOMPRESSED_BYTES} bytes)"
        ));
    }
    if uncompressed >= RATIO_CHECK_MIN_UNCOMPRESSED_BYTES {
        let denom = compressed.max(1);
        if uncompressed / denom > MAX_COMPRESSION_RATIO {
            return Err(format!(
                "archive entry exceeds maximum compression ratio ({uncompressed}/{denom})"
            ));
        }
    }
    Ok(())
}

/// Inspects a `.cbz`/`.zip` archive by reading only its Central Directory (zero image
/// decompression during library scans), enforcing entry count, total size, Zip Slip,
/// encryption, nested-archive, and zip-bomb guards.
///
/// # Errors
///
/// Returns an error if the archive cannot be opened, is encrypted, exceeds limits,
/// or triggers a decompression/parsing panic.
pub fn inspect_zip_archive(archive_path: &Path) -> Result<Vec<ArchiveImageEntry>, String> {
    catch_unwind(AssertUnwindSafe(|| inspect_zip_archive_inner(archive_path)))
        .map_err(|_| "archive inspection panicked on malformed data".to_string())?
}

fn inspect_zip_archive_inner(archive_path: &Path) -> Result<Vec<ArchiveImageEntry>, String> {
    let file = File::open(archive_path).map_err(|e| format!("failed to open archive: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("invalid zip/cbz archive: {e}"))?;

    let entry_count = archive.len();
    if entry_count > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "archive exceeds maximum entry count ({entry_count} > {MAX_ARCHIVE_ENTRIES})"
        ));
    }

    let mut total_uncompressed: u64 = 0;
    let mut images = Vec::new();

    for idx in 0..entry_count {
        let entry = archive
            .by_index_raw(idx)
            .map_err(|e| format!("failed to read archive entry header #{idx}: {e}"))?;

        if entry.encrypted() {
            return Err("encrypted archives are not supported".to_string());
        }

        let raw_name = entry
            .name()
            .map_err(|e| format!("invalid archive entry name #{idx}: {e}"))?
            .into_owned();
        if entry.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }
        if !is_safe_archive_entry_name(&raw_name) {
            return Err(format!("unsafe archive entry path rejected: {raw_name}"));
        }

        let uncompressed = entry.size();
        let compressed = entry.compressed_size();
        total_uncompressed = total_uncompressed
            .checked_add(uncompressed)
            .ok_or_else(|| "archive total uncompressed size overflow".to_string())?;
        if total_uncompressed > MAX_ARCHIVE_TOTAL_UNCOMPRESSED_BYTES {
            return Err(format!(
                "archive exceeds maximum total uncompressed size ({total_uncompressed} bytes)"
            ));
        }

        let file_name = raw_name.rsplit(['/', '\\']).next().unwrap_or(&raw_name);
        if file_name.starts_with("._") {
            continue;
        }

        let Some(ext_raw) = Path::new(file_name).extension().and_then(|e| e.to_str()) else {
            continue;
        };
        let ext_lower = ext_raw.to_ascii_lowercase();
        if is_nested_archive_extension(&ext_lower) {
            // Nested archives are explicitly ignored per security policy.
            continue;
        }
        let Some(static_ext) = static_image_extension(&ext_lower) else {
            continue;
        };

        validate_entry_bounds(uncompressed, compressed)?;

        images.push(ArchiveImageEntry {
            entry_index: idx,
            display_name: file_name.to_string(),
            internal_name: raw_name,
            extension: static_ext,
            uncompressed_bytes: uncompressed,
        });
    }

    images.sort_by(|a, b| natural_cmp(&a.internal_name, &b.internal_name));
    Ok(images)
}

/// Reads a single image entry from a `.cbz`/`.zip` archive directly into memory without
/// extracting anything to disk, enforcing strict byte limits and `catch_unwind`.
///
/// # Errors
///
/// Returns an error if the archive or entry is invalid, encrypted, oversized, or corrupted.
pub fn read_zip_entry_bytes(archive_path: &Path, entry_index: usize) -> Result<Vec<u8>, String> {
    catch_unwind(AssertUnwindSafe(|| {
        read_zip_entry_bytes_inner(archive_path, entry_index)
    }))
    .map_err(|_| "archive entry decompression panicked on malformed data".to_string())?
}

#[derive(Default)]
struct ZipHandlePool {
    order: VecDeque<SolidCacheKey>,
    /// Idle open `ZipArchive<File>` handles per archive key (up to `MAX_ZIP_HANDLES_PER_ARCHIVE`).
    pools: HashMap<SolidCacheKey, Vec<zip::ZipArchive<File>>>,
    /// Short-lived `fs::metadata` cache keyed by archive path to skip redundant `stat()` calls.
    stat_cache: HashMap<PathBuf, (Instant, u64, u64)>,
}

impl ZipHandlePool {
    fn resolve_key(&mut self, archive_path: &Path) -> Result<SolidCacheKey, String> {
        let now = Instant::now();
        if let Some(&(checked_at, modified_ms, file_size)) = self.stat_cache.get(archive_path)
            && now.duration_since(checked_at) < ARCHIVE_STAT_CACHE_TTL
        {
            return Ok(SolidCacheKey {
                path: archive_path.to_path_buf(),
                modified_ms,
                file_size,
            });
        }
        let meta =
            fs::metadata(archive_path).map_err(|e| format!("failed to inspect archive: {e}"))?;
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| u64::try_from(d.as_millis()).ok())
            .unwrap_or(0);
        let file_size = meta.len();
        if self.stat_cache.len() > MAX_OPEN_ZIP_ARCHIVES * 4 {
            self.stat_cache
                .retain(|_, (ts, _, _)| now.duration_since(*ts) < ARCHIVE_STAT_CACHE_TTL);
        }
        self.stat_cache
            .insert(archive_path.to_path_buf(), (now, modified_ms, file_size));
        Ok(SolidCacheKey {
            path: archive_path.to_path_buf(),
            modified_ms,
            file_size,
        })
    }

    fn checkout(&mut self, key: &SolidCacheKey) -> Option<zip::ZipArchive<File>> {
        let pool = self.pools.get_mut(key)?;
        let handle = pool.pop()?;
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
            self.order.push_back(key.clone());
        }
        Some(handle)
    }

    fn checkin(&mut self, key: SolidCacheKey, handle: zip::ZipArchive<File>) {
        if let Some(pos) = self.order.iter().position(|k| k == &key) {
            self.order.remove(pos);
        } else {
            while self.order.len() >= MAX_OPEN_ZIP_ARCHIVES {
                if let Some(oldest) = self.order.pop_front() {
                    self.pools.remove(&oldest);
                }
            }
        }
        self.order.push_back(key.clone());
        let entry = self.pools.entry(key).or_default();
        if entry.len() < MAX_ZIP_HANDLES_PER_ARCHIVE {
            entry.push(handle);
        }
    }

    fn evict_path(&mut self, archive_path: &Path) {
        self.order.retain(|k| k.path != archive_path);
        self.pools.retain(|k, _| k.path != archive_path);
        self.stat_cache.remove(archive_path);
    }
}

fn zip_handle_pool() -> &'static Mutex<ZipHandlePool> {
    static POOL: OnceLock<Mutex<ZipHandlePool>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(ZipHandlePool::default()))
}

struct ZipHandleLease {
    key: SolidCacheKey,
    handle: Option<zip::ZipArchive<File>>,
}

impl Drop for ZipHandleLease {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take()
            && let Ok(mut pool) = zip_handle_pool().lock()
        {
            pool.checkin(self.key.clone(), handle);
        }
    }
}

/// Drops any cached open file handles for `archive_path` (e.g. before trashing or moving).
pub fn evict_zip_handle(archive_path: &Path) {
    if let Ok(mut pool) = zip_handle_pool().lock() {
        pool.evict_path(archive_path);
    }
}

fn read_zip_entry_bytes_inner(archive_path: &Path, entry_index: usize) -> Result<Vec<u8>, String> {
    // 1. Resolve cache key (with short TTL stat cache) and try to check out an idle handle.
    let (key, existing_handle) = {
        let mut pool = zip_handle_pool()
            .lock()
            .map_err(|_| "zip handle pool poisoned".to_string())?;
        let key = pool.resolve_key(archive_path)?;
        let handle = pool.checkout(&key);
        (key, handle)
    };

    // 2. Open outside the global pool lock so concurrent threads never block on I/O (SHI-143).
    let archive = match existing_handle {
        Some(h) => h,
        None => {
            let file =
                File::open(archive_path).map_err(|e| format!("failed to open archive: {e}"))?;
            zip::ZipArchive::new(file).map_err(|e| format!("invalid zip/cbz archive: {e}"))?
        }
    };

    let mut lease = ZipHandleLease {
        key,
        handle: Some(archive),
    };
    let archive = lease.handle.as_mut().expect("zip handle present in lease");

    if entry_index >= archive.len() {
        return Err("archive entry index out of bounds".to_string());
    }

    let entry = archive
        .by_index(entry_index)
        .map_err(|e| format!("failed to open archive entry #{entry_index}: {e}"))?;

    if entry.encrypted() {
        return Err("encrypted archives are not supported".to_string());
    }
    let entry_name = entry
        .name()
        .map_err(|e| format!("invalid archive entry name: {e}"))?;
    if !is_safe_archive_entry_name(&entry_name) {
        return Err("unsafe archive entry path rejected".to_string());
    }

    let declared_uncompressed = entry.size();
    let declared_compressed = entry.compressed_size();
    validate_entry_bounds(declared_uncompressed, declared_compressed)?;

    let reserve = usize::try_from(declared_uncompressed.min(8 * 1024 * 1024)).unwrap_or(0);
    let mut out = Vec::with_capacity(reserve);
    let mut limited = entry.take(MAX_ENTRY_UNCOMPRESSED_BYTES + 1);
    limited
        .read_to_end(&mut out)
        .map_err(|e| format!("failed to decompress archive entry: {e}"))?;

    if (out.len() as u64) > MAX_ENTRY_UNCOMPRESSED_BYTES {
        return Err("archive entry actual decompressed size exceeds limit".to_string());
    }
    Ok(out)
}

/// Maximum number of preceding image pages retained in the `.7z` sliding window
/// so backward page turns avoid re-decompressing the solid block (SHI-142).
const SOLID_BACKWARD_WINDOW_PAGES: usize = 4;

/// Hint telling archive readers whether the caller needs only one isolated entry
/// (e.g. a folder cover thumbnail) or sequential chapter reading (SHI-142).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveReadIntent {
    /// Stop decompression immediately once the target entry has been read.
    SingleEntry,
    /// Retain a small look-behind window and forward look-ahead window in the solid cache.
    SequentialReading,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SolidCacheKey {
    path: PathBuf,
    modified_ms: u64,
    file_size: u64,
}

struct CachedSevenZArchive {
    entries: HashMap<usize, Arc<[u8]>>,
    total_bytes: usize,
}

#[derive(Default)]
struct SolidArchiveCache {
    order: VecDeque<SolidCacheKey>,
    archives: HashMap<SolidCacheKey, CachedSevenZArchive>,
    total_bytes: usize,
}

impl SolidArchiveCache {
    fn get(&mut self, key: &SolidCacheKey, entry_index: usize) -> Option<Arc<[u8]>> {
        let bytes = Arc::clone(self.archives.get(key)?.entries.get(&entry_index)?);
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
            self.order.push_back(key.clone());
        }
        Some(bytes)
    }

    fn insert(&mut self, key: SolidCacheKey, entries: HashMap<usize, Arc<[u8]>>, bytes: usize) {
        if bytes > SOLID_CACHE_MAX_BYTES {
            return;
        }
        if let Some(old) = self.archives.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.total_bytes);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        while self.archives.len() >= SOLID_CACHE_MAX_ARCHIVES
            || self.total_bytes.saturating_add(bytes) > SOLID_CACHE_MAX_BYTES
        {
            let Some(evict_key) = self.order.pop_front() else {
                break;
            };
            if let Some(evicted) = self.archives.remove(&evict_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.total_bytes);
            }
        }
        self.order.push_back(key.clone());
        self.archives.insert(
            key,
            CachedSevenZArchive {
                entries,
                total_bytes: bytes,
            },
        );
        self.total_bytes = self.total_bytes.saturating_add(bytes);
    }
}

fn solid_cache() -> &'static Mutex<SolidArchiveCache> {
    static CACHE: OnceLock<Mutex<SolidArchiveCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(SolidArchiveCache::default()))
}

fn per_archive_lock(path: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().expect("per-archive lock table poisoned");
    if guard.len() > 256 {
        guard.retain(|_, lock| Arc::strong_count(lock) > 1);
    }
    Arc::clone(
        guard
            .entry(path.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(()))),
    )
}

fn validate_7z_total_ratio(total_uncompressed: u64, archive_file_size: u64) -> Result<(), String> {
    if total_uncompressed >= RATIO_CHECK_MIN_UNCOMPRESSED_BYTES {
        let denom = archive_file_size.max(1);
        if total_uncompressed / denom > MAX_COMPRESSION_RATIO {
            return Err(format!(
                "7z archive exceeds maximum compression ratio ({total_uncompressed}/{denom})"
            ));
        }
    }
    Ok(())
}

fn build_solid_cache_key(path: &Path) -> Option<SolidCacheKey> {
    let meta = fs::metadata(path).ok()?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0);
    Some(SolidCacheKey {
        path: path.to_path_buf(),
        modified_ms,
        file_size: meta.len(),
    })
}

/// Inspects a supported archive (`.cbz`, `.zip`, `.7z`, `.cb7`) without extracting anything
/// to disk, enforcing all security guards.
///
/// # Errors
///
/// Returns an error if the archive is unreadable, encrypted, unsafe, oversized, or corrupted.
pub fn inspect_archive(archive_path: &Path) -> Result<Vec<ArchiveImageEntry>, String> {
    if is_sevenz_path(archive_path) {
        inspect_7z_archive(archive_path)
    } else {
        inspect_zip_archive(archive_path)
    }
}

/// Reads a single image entry from any supported archive (`.cbz`, `.zip`, `.7z`, `.cb7`)
/// directly into memory, using a bounded solid-block cache for `.7z` archives.
///
/// # Errors
///
/// Returns an error if the archive or entry is unreadable, encrypted, oversized, or corrupted.
pub fn read_archive_entry_bytes(
    archive_path: &Path,
    entry_index: usize,
) -> Result<Vec<u8>, String> {
    if is_sevenz_path(archive_path) {
        read_7z_entry_arc_with_intent(
            archive_path,
            entry_index,
            ArchiveReadIntent::SequentialReading,
        )
        .map(|arc| arc.to_vec())
    } else {
        read_zip_entry_bytes(archive_path, entry_index)
    }
}

/// Reads a single image entry as a shared `Arc<[u8]>` with an explicit `ArchiveReadIntent`
/// so isolated cover/thumbnail reads stop immediately after the target entry and `.7z` cache
/// hits avoid copying megabytes of decoded bytes (SHI-142).
///
/// # Errors
///
/// Returns an error if the archive or entry is unreadable, encrypted, oversized, or corrupted.
pub fn read_archive_entry_arc(
    archive_path: &Path,
    entry_index: usize,
    intent: ArchiveReadIntent,
) -> Result<Arc<[u8]>, String> {
    if is_sevenz_path(archive_path) {
        read_7z_entry_arc_with_intent(archive_path, entry_index, intent)
    } else {
        read_zip_entry_bytes(archive_path, entry_index).map(Arc::from)
    }
}

/// Inspects a `.7z`/`.cb7` archive header without decompressing image payloads.
///
/// # Errors
///
/// Returns an error if the archive cannot be opened, is encrypted, violates Zip Slip or
/// size/entry bounds, or panics during header parsing.
pub fn inspect_7z_archive(archive_path: &Path) -> Result<Vec<ArchiveImageEntry>, String> {
    catch_unwind(AssertUnwindSafe(|| inspect_7z_archive_inner(archive_path)))
        .map_err(|_| "7z archive inspection panicked on malformed data".to_string())?
}

/// Maximum memory budget (in KiB) allowed for 7z header and dictionary decompression (256 MiB).
pub const MAX_7Z_MEMORY_LIMIT_KB: usize = 256 * 1024;

fn inspect_7z_archive_inner(archive_path: &Path) -> Result<Vec<ArchiveImageEntry>, String> {
    let mut file =
        File::open(archive_path).map_err(|e| format!("failed to open 7z archive: {e}"))?;
    let archive_file_size = file
        .metadata()
        .map_err(|e| format!("failed to stat 7z archive: {e}"))?
        .len();
    let archive = sevenz_rust2::Archive::read_with_memory_limit(
        &mut file,
        &sevenz_rust2::Password::empty(),
        MAX_7Z_MEMORY_LIMIT_KB,
    )
    .map_err(|e| {
        let msg = e.to_string();
        if msg.to_ascii_lowercase().contains("password")
            || msg.to_ascii_lowercase().contains("encrypt")
        {
            "encrypted archives are not supported".to_string()
        } else {
            format!("invalid 7z archive: {msg}")
        }
    })?;

    let entry_count = archive.files.len();
    if entry_count > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "archive exceeds maximum entry count ({entry_count} > {MAX_ARCHIVE_ENTRIES})"
        ));
    }

    let mut total_uncompressed: u64 = 0;
    let mut images = Vec::new();

    for (idx, entry) in archive.files.iter().enumerate() {
        if entry.is_directory || !entry.has_stream {
            continue;
        }
        let raw_name = entry.name().to_string();
        if raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }
        if !is_safe_archive_entry_name(&raw_name) {
            return Err(format!("unsafe archive entry path rejected: {raw_name}"));
        }

        let uncompressed = entry.size;
        validate_entry_bounds(uncompressed, archive_file_size)?;
        total_uncompressed = total_uncompressed
            .checked_add(uncompressed)
            .ok_or_else(|| "archive total uncompressed size overflow".to_string())?;
        if total_uncompressed > MAX_ARCHIVE_TOTAL_UNCOMPRESSED_BYTES {
            return Err(format!(
                "archive exceeds maximum total uncompressed size ({total_uncompressed} bytes)"
            ));
        }

        let file_name = raw_name.rsplit(['/', '\\']).next().unwrap_or(&raw_name);
        if file_name.starts_with("._") {
            continue;
        }

        let Some(ext_raw) = Path::new(file_name).extension().and_then(|e| e.to_str()) else {
            continue;
        };
        let ext_lower = ext_raw.to_ascii_lowercase();
        if is_nested_archive_extension(&ext_lower) {
            continue;
        }
        let Some(static_ext) = static_image_extension(&ext_lower) else {
            continue;
        };

        images.push(ArchiveImageEntry {
            entry_index: idx,
            display_name: file_name.to_string(),
            internal_name: raw_name,
            extension: static_ext,
            uncompressed_bytes: uncompressed,
        });
    }

    validate_7z_total_ratio(total_uncompressed, archive_file_size)?;
    images.sort_by(|a, b| natural_cmp(&a.internal_name, &b.internal_name));
    Ok(images)
}

/// Reads a single image entry from a `.7z`/`.cb7` archive into memory, serializing
/// decompression per archive and caching a sliding window of pages in a bounded LRU cache
/// so sequential page turns avoid repeated solid-block decompression.
///
/// # Errors
///
/// Returns an error if the archive or entry is invalid, encrypted, oversized, exceeds the
/// compression-ratio guard, or is corrupted.
pub fn read_7z_entry_bytes(archive_path: &Path, entry_index: usize) -> Result<Vec<u8>, String> {
    read_7z_entry_arc_with_intent(
        archive_path,
        entry_index,
        ArchiveReadIntent::SequentialReading,
    )
    .map(|arc| arc.to_vec())
}

/// Reads a `.7z`/`.cb7` entry as a shared `Arc<[u8]>` using the requested `ArchiveReadIntent` (SHI-142).
///
/// # Errors
///
/// Returns an error if the archive or entry is invalid, encrypted, oversized, exceeds the
/// compression-ratio guard, or is corrupted.
pub fn read_7z_entry_arc_with_intent(
    archive_path: &Path,
    entry_index: usize,
    intent: ArchiveReadIntent,
) -> Result<Arc<[u8]>, String> {
    catch_unwind(AssertUnwindSafe(|| {
        read_7z_entry_arc_with_budget(archive_path, entry_index, SOLID_CACHE_MAX_BYTES, intent)
    }))
    .map_err(|_| "7z archive decompression panicked on malformed data".to_string())?
}

#[cfg(test)]
fn read_7z_entry_bytes_with_budget(
    archive_path: &Path,
    entry_index: usize,
    window_budget_bytes: usize,
) -> Result<Vec<u8>, String> {
    read_7z_entry_arc_with_budget(
        archive_path,
        entry_index,
        window_budget_bytes,
        ArchiveReadIntent::SequentialReading,
    )
    .map(|arc| arc.to_vec())
}

fn read_7z_entry_arc_with_budget(
    archive_path: &Path,
    entry_index: usize,
    window_budget_bytes: usize,
    intent: ArchiveReadIntent,
) -> Result<Arc<[u8]>, String> {
    let cache_key = build_solid_cache_key(archive_path);
    if let Some(ref key) = cache_key
        && let Ok(mut guard) = solid_cache().lock()
        && let Some(hit) = guard.get(key, entry_index)
    {
        return Ok(hit);
    }

    // Serialize decompression per archive so concurrent prefetch/thumbnail requests
    // never decompress the same solid block twice in parallel (SHI-50).
    let archive_mutex = per_archive_lock(archive_path);
    let _archive_guard = archive_mutex
        .lock()
        .map_err(|_| "archive decompression lock poisoned".to_string())?;

    // Double-check cache after acquiring the per-archive lock.
    if let Some(ref key) = cache_key
        && let Ok(mut guard) = solid_cache().lock()
        && let Some(hit) = guard.get(key, entry_index)
    {
        return Ok(hit);
    }

    let archive_file_size = fs::metadata(archive_path)
        .map_err(|e| format!("failed to stat 7z archive: {e}"))?
        .len();

    let file = File::open(archive_path).map_err(|e| format!("failed to open 7z archive: {e}"))?;
    let mut reader = sevenz_rust2::ArchiveReader::new_with_memory_limit(
        file,
        sevenz_rust2::Password::empty(),
        MAX_7Z_MEMORY_LIMIT_KB,
    )
    .map_err(|e| format!("failed to open 7z archive: {e}"))?;

    let files = &reader.archive().files;
    if files.len() > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "archive exceeds maximum entry count ({} > {MAX_ARCHIVE_ENTRIES})",
            files.len()
        ));
    }
    if entry_index >= files.len() {
        return Err("archive entry index out of bounds".to_string());
    }

    let mut total_declared: u64 = 0;
    let mut name_to_index: HashMap<String, usize> = HashMap::with_capacity(files.len());
    for (idx, f) in files.iter().enumerate() {
        if !f.is_directory && f.has_stream {
            total_declared = total_declared
                .checked_add(f.size)
                .ok_or_else(|| "archive total uncompressed size overflow".to_string())?;
            name_to_index.entry(f.name().to_string()).or_insert(idx);
        }
    }
    if total_declared > MAX_ARCHIVE_TOTAL_UNCOMPRESSED_BYTES {
        return Err(format!(
            "archive exceeds maximum total uncompressed size ({total_declared} bytes)"
        ));
    }
    validate_7z_total_ratio(total_declared, archive_file_size)?;

    let target_name = files[entry_index].name().to_string();
    if !is_safe_archive_entry_name(&target_name) {
        return Err("unsafe archive entry path rejected".to_string());
    }

    #[cfg(test)]
    SEVENZ_DECOMPRESS_PASSES.with(|c| c.set(c.get() + 1));

    let mut target_bytes: Option<Arc<[u8]>> = None;
    let mut window_entries: HashMap<usize, Arc<[u8]>> = HashMap::new();
    let mut window_total_bytes: usize = 0;
    let lookbehind_budget = window_budget_bytes / 4;
    let mut lookbehind: VecDeque<(usize, Arc<[u8]>)> = VecDeque::new();
    let mut lookbehind_bytes: usize = 0;

    let iter_res = reader.for_each_entries(|entry, stream| {
        if entry.is_directory || !entry.has_stream {
            return Ok(true);
        }
        let raw_name = entry.name();
        let is_target = raw_name == target_name;
        if !is_safe_archive_entry_name(raw_name) {
            if is_target {
                return Err(sevenz_rust2::Error::Other(
                    "unsafe archive entry path rejected".into(),
                ));
            }
            return Ok(true);
        }

        let mapped_idx = name_to_index.get(raw_name).copied();
        let file_name = raw_name.rsplit(['/', '\\']).next().unwrap_or(raw_name);
        let is_supported_image = Path::new(file_name)
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .is_some_and(|ext| static_image_extension(&ext).is_some());

        if !is_target && !is_supported_image {
            return Ok(true);
        }

        // For SingleEntry reads (e.g. cover thumbnails), skip all entries before target
        // without allocating.
        if intent == ArchiveReadIntent::SingleEntry && !is_target && target_bytes.is_none() {
            return Ok(true);
        }

        if entry.size > MAX_ENTRY_UNCOMPRESSED_BYTES {
            if is_target {
                return Err(sevenz_rust2::Error::Other(
                    "archive entry exceeds maximum allowed size".into(),
                ));
            }
            return Ok(true);
        }

        // For SequentialReading before reaching the target, retain a small ring buffer of
        // the last few pages so backward page turns hit the cache without re-decompressing.
        if !is_target && target_bytes.is_none() {
            let entry_len = usize::try_from(entry.size).unwrap_or(usize::MAX);
            if lookbehind_budget == 0 || entry_len > lookbehind_budget {
                return Ok(true);
            }
            let reserve = entry_len.min(8 * 1024 * 1024);
            let mut buf = Vec::with_capacity(reserve);
            stream
                .take(MAX_ENTRY_UNCOMPRESSED_BYTES + 1)
                .read_to_end(&mut buf)?;
            if (buf.len() as u64) <= MAX_ENTRY_UNCOMPRESSED_BYTES
                && let Some(idx) = mapped_idx
            {
                let arc: Arc<[u8]> = Arc::from(buf);
                while lookbehind.len() >= SOLID_BACKWARD_WINDOW_PAGES
                    || lookbehind_bytes.saturating_add(arc.len()) > lookbehind_budget
                {
                    if let Some((_, dropped)) = lookbehind.pop_front() {
                        lookbehind_bytes = lookbehind_bytes.saturating_sub(dropped.len());
                    } else {
                        break;
                    }
                }
                if lookbehind_bytes.saturating_add(arc.len()) <= lookbehind_budget {
                    lookbehind_bytes = lookbehind_bytes.saturating_add(arc.len());
                    lookbehind.push_back((idx, arc));
                }
            }
            return Ok(true);
        }

        // Once we already have the target and the next look-ahead page would exceed the
        // sliding-window budget, stop the entire 7z traversal immediately via sentinel error
        // (in sevenz-rust2, Ok(false) only skips the current solid block).
        if target_bytes.is_some()
            && window_total_bytes.saturating_add(usize::try_from(entry.size).unwrap_or(usize::MAX))
                > window_budget_bytes
        {
            return Err(sevenz_rust2::Error::Other(EARLY_STOP_SENTINEL.into()));
        }

        let reserve = usize::try_from(entry.size.min(8 * 1024 * 1024)).unwrap_or(0);
        let mut buf = Vec::with_capacity(reserve);
        stream
            .take(MAX_ENTRY_UNCOMPRESSED_BYTES + 1)
            .read_to_end(&mut buf)?;

        if (buf.len() as u64) > MAX_ENTRY_UNCOMPRESSED_BYTES {
            if is_target {
                return Err(sevenz_rust2::Error::Other(
                    "archive entry actual decompressed size exceeds limit".into(),
                ));
            }
            return Ok(true);
        }

        let arc: Arc<[u8]> = Arc::from(buf);

        if is_target {
            target_bytes = Some(Arc::clone(&arc));
            // Commit look-behind pages into the cache window (most recent first) while staying
            // within budget after reserving room for the target page.
            if intent == ArchiveReadIntent::SequentialReading {
                let target_len = arc.len();
                let mut remaining_for_behind = window_budget_bytes.saturating_sub(target_len);
                for (prev_idx, prev_arc) in lookbehind.drain(..).rev() {
                    if prev_arc.len() <= remaining_for_behind {
                        remaining_for_behind = remaining_for_behind.saturating_sub(prev_arc.len());
                        window_total_bytes = window_total_bytes.saturating_add(prev_arc.len());
                        window_entries.insert(prev_idx, prev_arc);
                    }
                }
            }
        }

        if is_supported_image
            && let Some(idx) = mapped_idx
            && window_total_bytes.saturating_add(arc.len()) <= window_budget_bytes
        {
            window_total_bytes = window_total_bytes.saturating_add(arc.len());
            window_entries.insert(idx, arc);
        }

        // For SingleEntry reads, stop immediately after reading the target entry.
        if is_target && intent == ArchiveReadIntent::SingleEntry {
            return Err(sevenz_rust2::Error::Other(EARLY_STOP_SENTINEL.into()));
        }

        Ok(true)
    });

    if let Err(err) = iter_res {
        let msg = err.to_string();
        if !msg.contains(EARLY_STOP_SENTINEL) {
            return Err(format!("failed to decompress 7z entry: {msg}"));
        }
    }

    if !window_entries.is_empty()
        && let Some(key) = cache_key
        && let Ok(mut guard) = solid_cache().lock()
    {
        guard.insert(key, window_entries, window_total_bytes);
    }

    target_bytes.ok_or_else(|| "archive entry not found".to_string())
}

/// Packages an ordered list of `(entry_name, source_path)` image files into a `.cbz` archive
/// using `Stored` compression (lossless and fast for already-compressed images), preserving
/// the exact input order and enforcing archive entry/size caps.
///
/// # Errors
///
/// Returns an error if the image list is empty, exceeds archive limits, or I/O fails.
pub fn compress_images_to_cbz(
    images: &[(String, PathBuf)],
    dest_cbz: &Path,
) -> Result<usize, String> {
    use std::io::Write as _;

    if images.is_empty() {
        return Err("no images to compress".to_string());
    }
    if images.len() > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "too many images ({}) for CBZ archive (limit {MAX_ARCHIVE_ENTRIES})",
            images.len()
        ));
    }
    if let Ok(meta) = fs::symlink_metadata(dest_cbz)
        && meta.file_type().is_symlink()
    {
        return Err("refusing to write CBZ through a symbolic link".to_string());
    }

    let parent = dest_cbz
        .parent()
        .ok_or_else(|| "invalid CBZ destination".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("failed to prepare destination dir: {e}"))?;

    let tmp_path = dest_cbz.with_extension("cbz.tmp");
    let file =
        File::create(&tmp_path).map_err(|e| format!("failed to create temporary CBZ file: {e}"))?;
    let mut writer = zip::ZipWriter::new(file);
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

    let mut cumulative_bytes: u64 = 0;
    let mut used_names = std::collections::HashSet::with_capacity(images.len());

    let write_res: Result<usize, String> = (|| {
        for (idx, (raw_name, src_path)) in images.iter().enumerate() {
            let meta =
                fs::symlink_metadata(src_path).map_err(|e| format!("failed to stat image: {e}"))?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("refusing to package non-regular image file".to_string());
            }
            let size = meta.len();
            if size > MAX_ENTRY_UNCOMPRESSED_BYTES {
                return Err("image exceeds single-entry archive limit".to_string());
            }
            cumulative_bytes = cumulative_bytes.saturating_add(size);
            if cumulative_bytes > MAX_ARCHIVE_TOTAL_UNCOMPRESSED_BYTES {
                return Err("archive exceeds cumulative uncompressed size limit".to_string());
            }

            let base_name = Path::new(raw_name)
                .file_name()
                .and_then(|s| s.to_str())
                .filter(|s| is_safe_archive_entry_name(s))
                .map_or_else(|| format!("{:05}.png", idx + 1), str::to_string);

            let entry_name = if used_names.insert(base_name.to_ascii_lowercase()) {
                base_name
            } else {
                let prefixed = format!("{:05}_{base_name}", idx + 1);
                used_names.insert(prefixed.to_ascii_lowercase());
                prefixed
            };

            let bytes = fs::read(src_path).map_err(|e| format!("failed to read image: {e}"))?;
            writer
                .start_file(&entry_name, options)
                .map_err(|e| format!("failed to write CBZ entry: {e}"))?;
            writer
                .write_all(&bytes)
                .map_err(|e| format!("failed to stream CBZ entry: {e}"))?;
        }
        writer
            .finish()
            .map_err(|e| format!("failed to finalize CBZ archive: {e}"))?;
        Ok(images.len())
    })();

    match write_res {
        Ok(count) => {
            fs::rename(&tmp_path, dest_cbz).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("failed to move finalized CBZ into place: {e}")
            })?;
            Ok(count)
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

fn safe_flat_output_filename(
    internal_name: &str,
    index: usize,
    ext: &str,
    used: &mut std::collections::HashSet<String>,
) -> String {
    let raw_leaf = internal_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    let candidate = if !raw_leaf.is_empty()
        && crate::folder_ops::validate_folder_name(raw_leaf).is_ok()
        && is_safe_archive_entry_name(raw_leaf)
    {
        raw_leaf.to_string()
    } else {
        format!("{:05}.{ext}", index + 1)
    };

    if used.insert(candidate.to_ascii_lowercase()) {
        candidate
    } else {
        let dedup = format!("{:05}_{candidate}", index + 1);
        used.insert(dedup.to_ascii_lowercase());
        dedup
    }
}

/// Safely extracts all validated image entries of an archive into `dest_dir`.
///
/// Security invariants:
/// - Reuses `inspect_archive` (Zip-Slip filter, entry count cap, single-entry and total size caps,
///   and decompression-ratio guard).
/// - Flattens every entry into a validated single filename under the canonicalized `dest_dir` so
///   no entry can ever escape `dest_dir` via `..`, absolute paths, or Windows drive prefixes.
///
/// # Errors
///
/// Returns an error if the archive cannot be inspected, contains no valid images, or writing fails.
pub fn extract_archive_to_dir(archive_path: &Path, dest_dir: &Path) -> Result<usize, String> {
    let entries = inspect_archive(archive_path)?;
    if entries.is_empty() {
        return Err("archive contains no extractable images".to_string());
    }
    if let Ok(meta) = fs::symlink_metadata(dest_dir)
        && meta.file_type().is_symlink()
    {
        return Err("refusing to extract into a symbolic link".to_string());
    }
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("failed to create extraction directory: {e}"))?;
    let canonical_dest = fs::canonicalize(dest_dir)
        .map_err(|e| format!("failed to canonicalize extraction directory: {e}"))?;

    let mut used = std::collections::HashSet::with_capacity(entries.len());
    let mut cumulative_bytes: u64 = 0;
    let mut extracted = 0usize;

    for (idx, entry) in entries.iter().enumerate() {
        if !is_safe_archive_entry_name(&entry.internal_name) {
            continue;
        }
        let bytes = read_archive_entry_bytes(archive_path, entry.entry_index)?;
        cumulative_bytes = cumulative_bytes.saturating_add(bytes.len() as u64);
        if cumulative_bytes > MAX_ARCHIVE_TOTAL_UNCOMPRESSED_BYTES {
            return Err("extraction aborted: cumulative size limit exceeded".to_string());
        }
        let file_name =
            safe_flat_output_filename(&entry.internal_name, idx, entry.extension, &mut used);
        let out_path = canonical_dest.join(&file_name);
        if out_path.parent() != Some(canonical_dest.as_path()) {
            return Err("extraction path escaped destination directory".to_string());
        }
        fs::write(&out_path, &bytes)
            .map_err(|e| format!("failed to write extracted image: {e}"))?;
        extracted += 1;
    }

    if extracted == 0 {
        return Err("no safe image entries extracted from archive".to_string());
    }
    Ok(extracted)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use tempfile::tempdir;
    use zip::write::SimpleFileOptions;

    use super::*;

    fn build_test_cbz(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).expect("create cbz");
        let mut writer = zip::ZipWriter::new(file);
        let opts =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in entries {
            writer.start_file(*name, opts).expect("start_file");
            writer.write_all(bytes).expect("write_all");
        }
        writer.finish().expect("finish zip");
    }

    #[test]
    fn lists_and_reads_cbz_images_in_natural_order_in_memory() {
        let dir = tempdir().expect("tempdir");
        let cbz_path = dir.path().join("Chapter 01.cbz");
        build_test_cbz(
            &cbz_path,
            &[
                ("page_10.png", b"png-10"),
                ("notes.txt", b"ignored text"),
                ("nested.cbz", b"ignored nested archive"),
                ("page_2.png", b"png-2"),
                ("page_1.png", b"png-1"),
            ],
        );

        let entries = inspect_zip_archive(&cbz_path).expect("inspect cbz");
        let names: Vec<&str> = entries.iter().map(|e| e.display_name.as_str()).collect();
        assert_eq!(names, vec!["page_1.png", "page_2.png", "page_10.png"]);

        let page2_bytes =
            read_zip_entry_bytes(&cbz_path, entries[1].entry_index).expect("read page 2");
        assert_eq!(page2_bytes, b"png-2");
    }

    #[test]
    fn rejects_zip_slip_and_decompression_bombs() {
        assert!(!is_safe_archive_entry_name("../evil.png"));
        assert!(!is_safe_archive_entry_name("a/../../evil.png"));
        assert!(!is_safe_archive_entry_name("/etc/passwd"));
        assert!(!is_safe_archive_entry_name(r"C:\Windows\evil.png"));
        assert!(!is_safe_archive_entry_name("a/D:page.png"));
        assert!(!is_safe_archive_entry_name("nom:flux.png"));
        assert!(!is_safe_archive_entry_name("page\0.png"));
        assert!(is_safe_archive_entry_name("vol1/001.webp"));

        assert_eq!(
            sanitize_archive_output_filename("a/D:page.png", "png"),
            "page.png"
        );
        assert_eq!(
            sanitize_archive_output_filename("nom:flux.png", "png"),
            "page.png"
        );
        assert_eq!(
            sanitize_archive_output_filename("NUL.png", "png"),
            "page.png"
        );
        assert_eq!(
            sanitize_archive_output_filename("COM1.png", "webp"),
            "page.webp"
        );
        assert_eq!(
            sanitize_archive_output_filename("001.png", "png"),
            "001.png"
        );

        // Bomb: 50 MiB uncompressed from 10 KiB compressed (ratio 5000x > 100x)
        assert!(validate_entry_bounds(50 * 1024 * 1024, 10 * 1024).is_err());
        // Oversized single entry (> 64 MiB)
        assert!(validate_entry_bounds(65 * 1024 * 1024, 65 * 1024 * 1024).is_err());
        // Normal 4 MiB PNG compressed to 3.8 MiB
        assert!(validate_entry_bounds(4 * 1024 * 1024, 3_800_000).is_ok());

        // Zip Slip archive on disk must be rejected by inspect_zip_archive
        let dir = tempdir().expect("tempdir");
        let slip_cbz = dir.path().join("slip.cbz");
        build_test_cbz(&slip_cbz, &[("../escape.png", b"bad")]);
        let err = inspect_zip_archive(&slip_cbz).expect_err("must reject zip slip");
        assert!(err.contains("unsafe archive entry"));
    }

    #[test]
    fn lists_and_reads_7z_archive_with_solid_cache() {
        let dir = tempdir().expect("tempdir");
        let archive_path = dir.path().join("Volume 01.7z");

        {
            let mut writer =
                sevenz_rust2::ArchiveWriter::create(&archive_path).expect("create 7z writer");
            for (name, payload) in [
                ("page_10.png", b"sevenz-png-10".as_slice()),
                ("readme.txt", b"ignored text".as_slice()),
                ("page_2.png", b"sevenz-png-2".as_slice()),
                ("page_1.png", b"sevenz-png-1".as_slice()),
            ] {
                let mut entry = sevenz_rust2::ArchiveEntry::new_file(name);
                entry.size = payload.len() as u64;
                writer
                    .push_archive_entry(entry, Some(std::io::Cursor::new(payload)))
                    .expect("push 7z entry");
            }
            writer.finish().expect("finish 7z");
        }

        assert!(is_supported_archive_extension("7z"));
        assert!(is_supported_archive_extension("cb7"));

        let entries = inspect_archive(&archive_path).expect("inspect 7z");
        let names: Vec<&str> = entries.iter().map(|e| e.display_name.as_str()).collect();
        assert_eq!(names, vec!["page_1.png", "page_2.png", "page_10.png"]);

        // First read populates solid cache; second read hits cache directly
        let p1 = read_archive_entry_bytes(&archive_path, entries[0].entry_index)
            .expect("read 7z page 1");
        assert_eq!(p1, b"sevenz-png-1");
        let p2 = read_archive_entry_bytes(&archive_path, entries[1].entry_index)
            .expect("read 7z page 2 (solid cache hit)");
        assert_eq!(p2, b"sevenz-png-2");
        let p10 = read_archive_entry_bytes(&archive_path, entries[2].entry_index)
            .expect("read 7z page 10 (solid cache hit)");
        assert_eq!(p10, b"sevenz-png-10");
    }

    #[test]
    fn rejects_7z_archive_with_high_compression_ratio() {
        let dir = tempdir().expect("tempdir");
        let bomb_path = dir.path().join("bomb.7z");
        // 2 MiB of zeros compresses to a few hundred bytes (> 100x ratio)
        let zeros = vec![0u8; 2 * 1024 * 1024];
        {
            let mut writer =
                sevenz_rust2::ArchiveWriter::create(&bomb_path).expect("create 7z bomb");
            let mut entry = sevenz_rust2::ArchiveEntry::new_file("01.png");
            entry.size = zeros.len() as u64;
            writer
                .push_archive_entry(entry, Some(std::io::Cursor::new(zeros.as_slice())))
                .expect("push bomb entry");
            writer.finish().expect("finish 7z bomb");
        }

        let err = inspect_archive(&bomb_path).expect_err("must reject high-ratio 7z bomb");
        assert!(
            err.contains("compression ratio"),
            "unexpected error for 7z bomb: {err}"
        );
    }

    #[test]
    fn sliding_window_caches_pages_beyond_budget_without_re_decompressing_each_page() {
        let dir = tempdir().expect("tempdir");
        let archive_path = dir.path().join("LargeVolume.7z");

        // 6 incompressible-ish pages of 32 KiB each (192 KiB total > 100 KiB test budget)
        let payloads: Vec<Vec<u8>> = (0..6u8)
            .map(|p| {
                (0usize..(32 * 1024))
                    .map(|i| ((i.wrapping_mul(31) ^ (usize::from(p) * 97)) & 0xff) as u8)
                    .collect()
            })
            .collect();
        {
            let mut writer = sevenz_rust2::ArchiveWriter::create(&archive_path).expect("create 7z");
            for (i, payload) in payloads.iter().enumerate() {
                let mut entry = sevenz_rust2::ArchiveEntry::new_file(&format!("page_{i:02}.png"));
                entry.size = payload.len() as u64;
                writer
                    .push_archive_entry(entry, Some(std::io::Cursor::new(payload.as_slice())))
                    .expect("push page");
            }
            writer.finish().expect("finish");
        }

        let entries = inspect_archive(&archive_path).expect("inspect large 7z");
        assert_eq!(entries.len(), 6);

        let before_passes = SEVENZ_DECOMPRESS_PASSES.with(Cell::get);
        let budget = 100 * 1024; // Fits 3 pages (96 KiB) per sliding window
        for (i, entry) in entries.iter().enumerate() {
            let bytes = read_7z_entry_bytes_with_budget(&archive_path, entry.entry_index, budget)
                .expect("read page");
            assert_eq!(bytes, payloads[i]);
        }
        let passes = SEVENZ_DECOMPRESS_PASSES.with(Cell::get) - before_passes;
        // 6 pages with 3-page sliding window -> only 2 decompression passes (not 6!)
        assert!(
            passes <= 2,
            "expected at most 2 sliding-window decompression passes for 6 pages, got {passes}"
        );
    }

    #[test]
    fn extract_archive_to_dir_blocks_zip_slip_and_writes_nothing_outside_dest() {
        let dir = tempdir().expect("tempdir");
        let outside_marker = dir.path().join("evil.png");
        let dest_dir = dir.path().join("extracted");
        let archive_path = dir.path().join("trapped.cbz");

        build_test_cbz(
            &archive_path,
            &[
                ("../evil.png", b"ESCAPED"),
                ("/abs/evil2.png", b"ESCAPED2"),
                ("C:\\evil3.png", b"ESCAPED3"),
                ("sub/../../escape.png", b"ESCAPED4"),
                ("001.png", b"SAFE_PAGE"),
            ],
        );

        let err = extract_archive_to_dir(&archive_path, &dest_dir)
            .expect_err("trapped archive must be rejected");
        assert!(
            err.contains("unsafe archive entry path rejected"),
            "unexpected error: {err}"
        );
        assert!(
            !outside_marker.exists(),
            "Zip-Slip entry must NEVER write outside destination directory"
        );
        assert!(
            !dest_dir.exists(),
            "rejected archive must not write anything into destination directory"
        );
    }

    #[test]
    fn zip_handle_pool_supports_parallel_reads_and_eviction() {
        let dir = tempdir().expect("tempdir");
        let archive_path = dir.path().join("parallel_pool.cbz");
        build_test_cbz(
            &archive_path,
            &[
                ("001.png", b"PAGE_ONE"),
                ("002.png", b"PAGE_TWO"),
                ("003.png", b"PAGE_THREE"),
                ("004.png", b"PAGE_FOUR"),
            ],
        );
        let entries = inspect_archive(&archive_path).expect("inspect");
        assert_eq!(entries.len(), 4);

        let barrier = Arc::new(std::sync::Barrier::new(4));
        let mut handles = Vec::new();
        for (i, entry) in entries.iter().enumerate() {
            let path = archive_path.clone();
            let idx = entry.entry_index;
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                let bytes = read_zip_entry_bytes(&path, idx).expect("parallel read");
                (i, bytes)
            }));
        }

        for h in handles {
            let (i, bytes) = h.join().expect("thread");
            let expected: &[u8] = match i {
                0 => b"PAGE_ONE",
                1 => b"PAGE_TWO",
                2 => b"PAGE_THREE",
                _ => b"PAGE_FOUR",
            };
            assert_eq!(bytes, expected);
        }

        // Evicting drops all pooled handles so the archive file can be deleted cleanly on Windows
        evict_zip_handle(&archive_path);
        fs::remove_file(&archive_path).expect("remove cbz after eviction");
    }

    #[test]
    fn sevenz_single_entry_stops_early_and_sequential_retains_lookbehind_arc() {
        let dir = tempdir().expect("tempdir");
        let archive_path = dir.path().join("intent_test.7z");
        let payloads: Vec<Vec<u8>> = (0..6usize)
            .map(|i| vec![u8::try_from(i + 10).unwrap_or(0); 8 * 1024])
            .collect();
        {
            let mut writer = sevenz_rust2::ArchiveWriter::create(&archive_path).expect("7z writer");
            for (i, data) in payloads.iter().enumerate() {
                let mut entry = sevenz_rust2::ArchiveEntry::new_file(&format!("p{i:02}.png"));
                entry.size = data.len() as u64;
                writer
                    .push_archive_entry(entry, Some(data.as_slice()))
                    .expect("push");
            }
            writer.finish().expect("finish");
        }

        let entries = inspect_archive(&archive_path).expect("inspect");
        assert_eq!(entries.len(), 6);

        // SingleEntry for page 0 must stop immediately and NOT populate page 1 in cache.
        let p0 = read_7z_entry_arc_with_intent(
            &archive_path,
            entries[0].entry_index,
            ArchiveReadIntent::SingleEntry,
        )
        .expect("read p0");
        assert_eq!(&*p0, payloads[0].as_slice());
        // Cache hit on p0 returns the exact same Arc allocation (zero-copy).
        let p0_hit = read_7z_entry_arc_with_intent(
            &archive_path,
            entries[0].entry_index,
            ArchiveReadIntent::SingleEntry,
        )
        .expect("read p0 hit");
        assert!(Arc::ptr_eq(&p0, &p0_hit));

        // SequentialReading starting at page 4 retains look-behind pages (3, 2) in cache
        // so stepping backward requires zero additional decompression passes.
        let before = SEVENZ_DECOMPRESS_PASSES.with(Cell::get);
        let p4 = read_7z_entry_arc_with_intent(
            &archive_path,
            entries[4].entry_index,
            ArchiveReadIntent::SequentialReading,
        )
        .expect("read p4");
        assert_eq!(&*p4, payloads[4].as_slice());
        let p3 = read_7z_entry_arc_with_intent(
            &archive_path,
            entries[3].entry_index,
            ArchiveReadIntent::SequentialReading,
        )
        .expect("read p3 from lookbehind");
        assert_eq!(&*p3, payloads[3].as_slice());
        let passes = SEVENZ_DECOMPRESS_PASSES.with(Cell::get) - before;
        assert_eq!(
            passes, 1,
            "backward turn to page 3 must hit look-behind cache without re-decompressing"
        );
    }
}
