use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Cursor, Read, Seek};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use image::codecs::gif::GifDecoder;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{
    AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, Rgb, RgbImage,
};
use sha2::{Digest, Sha256};

pub const MAX_THUMB_DIMENSION: u32 = 512;
pub const MEDIUM_THUMB_DIMENSION: u32 = 256;
pub const COMPACT_THUMB_DIMENSION: u32 = 96;
pub const MAX_SOURCE_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
pub const DEFAULT_MAX_THUMB_CACHE_BYTES: u64 = 512 * 1024 * 1024;
pub const CACHE_VERSION_PREFIX: &str = "v3_";
const JPEG_THUMB_QUALITY: u8 = 82;
const VIEW_JPEG_QUALITY: u8 = 88;
const MAX_DECODE_DIMENSION: u32 = 16_384;
const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbnailSize {
    /// Grid view cover/page thumbnail (512 px max dimension).
    Grid,
    /// Medium/compact grid thumbnail (256 px max dimension, 4x fewer pixels than Grid, SHI-135).
    Medium,
    /// Compact list/tree thumbnail (96 px max dimension).
    Compact,
}

impl ThumbnailSize {
    #[must_use]
    pub const fn max_dimension(self) -> u32 {
        match self {
            Self::Grid => MAX_THUMB_DIMENSION,
            Self::Medium => MEDIUM_THUMB_DIMENSION,
            Self::Compact => COMPACT_THUMB_DIMENSION,
        }
    }

    #[must_use]
    pub const fn cache_tag(self) -> &'static str {
        match self {
            Self::Grid => "512",
            Self::Medium => "256",
            Self::Compact => "96",
        }
    }
}

/// Computes the deterministic versioned cache stem (`v2_<size>_<sha256-prefix>`) for a thumbnail,
/// keyed on image identifier, byte size, modification timestamp, and target size.
#[must_use]
pub fn cache_stem_for(
    image_id: &str,
    size_bytes: u64,
    modified_ms: u64,
    size: ThumbnailSize,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(CACHE_VERSION_PREFIX.as_bytes());
    hasher.update(size.cache_tag().as_bytes());
    hasher.update(b":");
    hasher.update(image_id.as_bytes());
    hasher.update(b":");
    hasher.update(size_bytes.to_le_bytes());
    hasher.update(b":");
    hasher.update(modified_ms.to_le_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(32);
    for byte in &digest[..16] {
        use std::fmt::Write;
        let _ = write!(hex, "{byte:02x}");
    }
    format!("{CACHE_VERSION_PREFIX}{}_{hex}", size.cache_tag())
}

/// Extracts the 2-character hex shard subdirectory prefix from a cache stem (`v2_<size>_<hex>`).
fn shard_prefix(stem: &str) -> &str {
    stem.rsplit('_')
        .next()
        .and_then(|hex| hex.get(..2))
        .filter(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or("00")
}

/// Returns the sharded subdirectory (`<cache_dir>/<prefix2>`) for a given cache stem.
#[must_use]
pub fn sharded_cache_dir(cache_dir: &Path, stem: &str) -> PathBuf {
    cache_dir.join(shard_prefix(stem))
}

/// Returns the per-library cache root (`<thumbnails_root>/<library_id>`).
#[must_use]
pub fn library_cache_dir(thumbnails_root: &Path, library_id: &str) -> PathBuf {
    if is_safe_cache_segment(library_id) {
        thumbnails_root.join(library_id)
    } else {
        thumbnails_root.join("_invalid")
    }
}

fn is_safe_cache_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment.len() <= 80
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// Removes legacy flat thumbnail files at the root of `thumbnails_root` (both v1 lossless WebP
/// and pre-sharding flat v2 files) so disk space is reclaimed after upgrading to sharded storage.
pub fn cleanup_legacy_thumbnails(thumbnails_root: &Path) -> usize {
    let Ok(entries) = fs::read_dir(thumbnails_root) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        if fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Purges all cached thumbnails belonging to a removed library.
/// Returns the number of thumbnail files deleted.
pub fn purge_library_thumbnails(thumbnails_root: &Path, library_id: &str) -> usize {
    if !is_safe_cache_segment(library_id) {
        return 0;
    }
    let lib_dir = thumbnails_root.join(library_id);
    if !lib_dir.is_dir() {
        return 0;
    }
    let mut files = Vec::new();
    collect_cache_files(&lib_dir, 0, &mut files);
    let count = files.len();
    let _ = fs::remove_dir_all(&lib_dir);
    count
}

/// Bounded in-memory access log (`path -> unix_nanos`) so LRU eviction remains accurate
/// on Windows NTFS where filesystem `atime` updates are disabled or deferred (SHI-139).
const MAX_ACCESS_LOG_ENTRIES: usize = 32_768;

fn access_log() -> &'static Mutex<HashMap<PathBuf, u128>> {
    static LOG: OnceLock<Mutex<HashMap<PathBuf, u128>>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn record_thumbnail_access(path: &Path) {
    let now_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    if let Ok(mut map) = access_log().lock() {
        if map.len() >= MAX_ACCESS_LOG_ENTRIES && !map.contains_key(path) {
            map.clear();
        }
        map.insert(path.to_path_buf(), now_nanos);
    }
}

/// Tracks cumulative thumbnail bytes written during the active session so the cache
/// cap is enforced continuously without walking the cache directory on every single write (SHI-60).
static SESSION_WRITTEN_THUMB_BYTES: AtomicU64 = AtomicU64::new(0);

/// Records a newly written thumbnail's byte size and triggers LRU eviction whenever
/// cumulative session writes exceed `max_bytes / 8` (minimum 64 KiB).
pub fn notify_thumbnail_written(thumbnails_root: &Path, written_bytes: u64, max_bytes: u64) {
    if written_bytes == 0 || max_bytes == 0 {
        return;
    }
    let threshold = (max_bytes / 8).clamp(64 * 1024, 16 * 1024 * 1024);
    let prev = SESSION_WRITTEN_THUMB_BYTES.fetch_add(written_bytes, Ordering::Relaxed);
    if prev + written_bytes >= threshold {
        SESSION_WRITTEN_THUMB_BYTES.store(0, Ordering::Relaxed);
        let _ = enforce_cache_size_limit(thumbnails_root, max_bytes);
    }
}

/// Enforces a maximum byte budget across all cached thumbnails under `thumbnails_root`,
/// evicting the least-recently-used files (by access timestamp, falling back to mtime)
/// first until total size `<= max_bytes`. Returns the number of evicted files.
pub fn enforce_cache_size_limit(thumbnails_root: &Path, max_bytes: u64) -> usize {
    if !thumbnails_root.is_dir() {
        return 0;
    }

    let mut files: Vec<(PathBuf, u64, u128)> = Vec::new();
    collect_cache_files(thumbnails_root, 0, &mut files);

    let mut total_bytes: u64 = files.iter().map(|(_, size, _)| *size).sum();
    if total_bytes <= max_bytes {
        return 0;
    }

    // Oldest effective LRU timestamp first; tie-break by path for deterministic eviction.
    // Merge in-memory access timestamps with disk mtime so recently-read covers survive
    // eviction even when OS atime updates are disabled (SHI-139).
    if let Ok(log) = access_log().lock() {
        for (path, _, lru_nanos) in &mut files {
            if let Some(&mem_nanos) = log.get(path)
                && mem_nanos > *lru_nanos
            {
                *lru_nanos = mem_nanos;
            }
        }
    }
    files.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));

    let mut evicted = 0usize;
    let mut evicted_paths = Vec::new();
    for (path, size, _) in files {
        if total_bytes <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(size);
            evicted += 1;
            if let Some(parent) = path.parent()
                && parent != thumbnails_root
            {
                // Best-effort cleanup of empty shard directories
                let _ = fs::remove_dir(parent);
            }
            evicted_paths.push(path);
        }
    }
    if !evicted_paths.is_empty()
        && let Ok(mut log) = access_log().lock()
    {
        for p in evicted_paths {
            log.remove(&p);
        }
    }
    evicted
}

fn collect_cache_files(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, u64, u128)>) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_cache_files(&path, depth + 1, out);
        } else if file_type.is_file()
            && let Ok(meta) = entry.metadata()
        {
            let lru_nanos = meta
                .accessed()
                .ok()
                .or_else(|| meta.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            out.push((path, meta.len(), lru_nanos));
        }
    }
}

/// Returns cached thumbnail bytes for the requested `ThumbnailSize` (creating and caching
/// them atomically on a miss).
///
/// - Opaque sources (JPEG, opaque PNG/WebP/GIF) are encoded as lossy JPEG (quality 80) for
///   8x smaller files and faster encoding/decoding.
/// - Images with actual transparent pixels (`alpha < 255`) are encoded as WebP to preserve alpha.
/// - AVIF sources never serve the full raw file on `/thumb`: because Shiori avoids native C/NASM
///   AVIF decoder dependencies to stay pure-Rust and `cargo-deny` compliant on Windows, a compact
///   lightweight JPEG placeholder thumbnail is generated and cached instead (full AVIF files
///   remain decoded natively on GPU by WebView2 via `/image/<id>`).
///
/// # Errors
///
/// Returns an error string if the source file exceeds safety bounds, cannot be read,
/// or fails image decoding.
pub fn get_or_create_thumbnail(
    cache_dir: &Path,
    image_id: &str,
    source_path: &Path,
    extension: &str,
    size_bytes: u64,
    modified_ms: u64,
) -> Result<(Vec<u8>, &'static str), String> {
    get_or_create_thumbnail_sized(
        cache_dir,
        image_id,
        source_path,
        extension,
        size_bytes,
        modified_ms,
        ThumbnailSize::Grid,
    )
}

/// Fast existence check for a cached thumbnail without reading or decompressing source files.
#[must_use]
pub fn has_cached_thumbnail(
    cache_dir: &Path,
    image_id: &str,
    size_bytes: u64,
    modified_ms: u64,
    size: ThumbnailSize,
) -> bool {
    let stem = cache_stem_for(image_id, size_bytes, modified_ms, size);
    let shard_dir = sharded_cache_dir(cache_dir, &stem);
    let jpg_ok = fs::metadata(shard_dir.join(format!("{stem}.jpg")))
        .map(|m| m.len() > 0)
        .unwrap_or(false);
    if jpg_ok {
        return true;
    }
    fs::metadata(shard_dir.join(format!("{stem}.webp")))
        .map(|m| m.len() > 0)
        .unwrap_or(false)
}

/// Rate-limited wrapper around [`enforce_cache_size_limit`] running at most once per minute.
pub fn enforce_cache_size_limit_throttled(thumbnails_root: &Path, max_bytes: u64) -> usize {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    static LAST_PURGE: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    let lock = LAST_PURGE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        let now = Instant::now();
        if guard.is_some_and(|last| now.duration_since(last) < Duration::from_secs(60)) {
            return 0;
        }
        *guard = Some(now);
    }
    enforce_cache_size_limit(thumbnails_root, max_bytes)
}

/// Fast-path disk cache lookup that bypasses any generation queue or concurrency semaphore.
#[must_use]
pub fn try_read_cached_thumbnail(
    cache_dir: &Path,
    image_id: &str,
    size_bytes: u64,
    modified_ms: u64,
    size: ThumbnailSize,
) -> Option<(Vec<u8>, &'static str)> {
    let stem = cache_stem_for(image_id, size_bytes, modified_ms, size);
    let shard_dir = sharded_cache_dir(cache_dir, &stem);
    let jpg_cache_path = shard_dir.join(format!("{stem}.jpg"));
    if let Ok(existing) = fs::read(&jpg_cache_path)
        && !existing.is_empty()
    {
        record_thumbnail_access(&jpg_cache_path);
        return Some((existing, "image/jpeg"));
    }
    let webp_cache_path = shard_dir.join(format!("{stem}.webp"));
    if let Ok(existing) = fs::read(&webp_cache_path)
        && !existing.is_empty()
    {
        record_thumbnail_access(&webp_cache_path);
        return Some((existing, "image/webp"));
    }
    None
}

/// Sized variant of [`get_or_create_thumbnail`] supporting grid (`512px`), medium (`256px`)
/// and compact (`96px`) thumbnails.
///
/// # Errors
///
/// Returns an error string if the source file exceeds safety bounds, cannot be read,
/// or fails image decoding.
pub fn get_or_create_thumbnail_sized(
    cache_dir: &Path,
    image_id: &str,
    source_path: &Path,
    extension: &str,
    size_bytes: u64,
    modified_ms: u64,
    size: ThumbnailSize,
) -> Result<(Vec<u8>, &'static str), String> {
    if size_bytes == 0 {
        return Err("image file is empty".to_string());
    }
    if size_bytes > MAX_SOURCE_IMAGE_BYTES {
        return Err("image file exceeds maximum allowed size".to_string());
    }

    if let Some(hit) = try_read_cached_thumbnail(cache_dir, image_id, size_bytes, modified_ms, size)
    {
        return Ok(hit);
    }

    let stem = cache_stem_for(image_id, size_bytes, modified_ms, size);
    let shard_dir = sharded_cache_dir(cache_dir, &stem);
    let (bytes, mime, cache_ext) = generate_thumbnail_bytes(source_path, extension, size)?;
    let target = shard_dir.join(format!("{stem}.{cache_ext}"));
    let _ = write_cache_atomic(&shard_dir, &target, &bytes);

    Ok((bytes, mime))
}

/// Memory-backed variant of [`get_or_create_thumbnail_sized`] used for archive entries
/// (`.cbz`/`.zip`) so thumbnails are generated and cached without ever extracting the
/// source image to disk.
///
/// # Errors
///
/// Returns an error string if the raw bytes exceed limits, cannot be decoded, or panic.
pub fn get_or_create_thumbnail_from_bytes(
    cache_dir: &Path,
    image_id: &str,
    raw_bytes: &[u8],
    extension: &str,
    size_bytes: u64,
    modified_ms: u64,
    size: ThumbnailSize,
) -> Result<(Vec<u8>, &'static str), String> {
    if raw_bytes.is_empty() || size_bytes == 0 {
        return Err("image payload is empty".to_string());
    }
    if (raw_bytes.len() as u64) > MAX_SOURCE_IMAGE_BYTES {
        return Err("image payload exceeds maximum allowed size".to_string());
    }

    if let Some(hit) = try_read_cached_thumbnail(cache_dir, image_id, size_bytes, modified_ms, size)
    {
        return Ok(hit);
    }

    let stem = cache_stem_for(image_id, size_bytes, modified_ms, size);
    let shard_dir = sharded_cache_dir(cache_dir, &stem);
    let (bytes, mime, cache_ext) =
        generate_thumbnail_bytes_from_memory(raw_bytes, extension, size)?;
    let target = shard_dir.join(format!("{stem}.{cache_ext}"));
    let _ = write_cache_atomic(&shard_dir, &target, &bytes);

    Ok((bytes, mime))
}

fn generate_thumbnail_bytes_from_memory(
    raw_bytes: &[u8],
    extension: &str,
    size: ThumbnailSize,
) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    let max_dim = size.max_dimension();
    if extension.eq_ignore_ascii_case("avif") {
        let placeholder = shared_avif_placeholder_jpeg(size)?;
        return Ok((placeholder, "image/jpeg", "jpg"));
    }

    let ext_owned = extension.to_string();
    let result = catch_unwind(AssertUnwindSafe(
        move || -> Result<(Vec<u8>, &'static str, &'static str), String> {
            let decoded = if ext_owned.eq_ignore_ascii_case("gif") {
                let mut decoder = GifDecoder::new(Cursor::new(raw_bytes))
                    .map_err(|e| format!("invalid gif header: {e}"))?;
                decoder
                    .set_limits(build_decoder_limits())
                    .map_err(|e| format!("gif exceeds limits: {e}"))?;
                let first_frame = decoder
                    .into_frames()
                    .next()
                    .ok_or_else(|| "gif contains no frames".to_string())?
                    .map_err(|e| format!("failed to decode first gif frame: {e}"))?;
                DynamicImage::ImageRgba8(first_frame.into_buffer())
            } else {
                let mut reader = ImageReader::new(Cursor::new(raw_bytes))
                    .with_guessed_format()
                    .map_err(|e| format!("failed to detect image format: {e}"))?;
                reader.limits(build_decoder_limits());
                reader
                    .decode()
                    .map_err(|e| format!("failed to decode image from memory: {e}"))?
            };

            let prepared = crop_tall_webtoon_if_needed(decoded);
            let thumb = if prepared.width() <= max_dim && prepared.height() <= max_dim {
                prepared
            } else {
                prepared.thumbnail(max_dim, max_dim)
            };
            if has_real_transparency(&thumb) {
                let mut cursor = Cursor::new(Vec::new());
                thumb
                    .write_to(&mut cursor, ImageFormat::WebP)
                    .map_err(|e| format!("failed to encode WebP thumbnail: {e}"))?;
                Ok((cursor.into_inner(), "image/webp", "webp"))
            } else {
                let rgb = thumb.to_rgb8();
                let mut cursor = Cursor::new(Vec::new());
                let mut encoder = JpegEncoder::new_with_quality(&mut cursor, JPEG_THUMB_QUALITY);
                encoder
                    .encode(
                        rgb.as_raw(),
                        rgb.width(),
                        rgb.height(),
                        image::ExtendedColorType::Rgb8,
                    )
                    .map_err(|e| format!("failed to encode JPEG thumbnail: {e}"))?;
                Ok((cursor.into_inner(), "image/jpeg", "jpg"))
            }
        },
    ));

    match result {
        Ok(inner) => inner,
        Err(_) => Err("decoder panicked while processing archive image".to_string()),
    }
}

/// Memory-backed variant of [`generate_view_variant_bytes`] for archive entries.
///
/// # Errors
///
/// Returns an error string if decoding fails or panics.
pub fn generate_view_variant_from_bytes(
    raw_bytes: &[u8],
    target_width: u32,
) -> Result<Option<(Vec<u8>, &'static str)>, String> {
    if target_width == 0 || raw_bytes.is_empty() {
        return Ok(None);
    }
    let result = catch_unwind(AssertUnwindSafe(
        move || -> Result<Option<(Vec<u8>, &'static str)>, String> {
            let mut reader = ImageReader::new(Cursor::new(raw_bytes))
                .with_guessed_format()
                .map_err(|e| format!("failed to detect image format: {e}"))?;
            reader.limits(build_decoder_limits());
            let decoded = reader
                .decode()
                .map_err(|e| format!("failed to decode archive view image: {e}"))?;
            if decoded.width() <= target_width {
                return Ok(None);
            }
            let resized = decoded.thumbnail(target_width, u32::MAX);
            if has_real_transparency(&resized) {
                let mut cursor = Cursor::new(Vec::new());
                resized
                    .write_to(&mut cursor, ImageFormat::WebP)
                    .map_err(|e| format!("failed to encode WebP view variant: {e}"))?;
                Ok(Some((cursor.into_inner(), "image/webp")))
            } else {
                let rgb = resized.to_rgb8();
                let mut cursor = Cursor::new(Vec::new());
                let mut encoder = JpegEncoder::new_with_quality(&mut cursor, 88);
                encoder
                    .encode(
                        rgb.as_raw(),
                        rgb.width(),
                        rgb.height(),
                        image::ExtendedColorType::Rgb8,
                    )
                    .map_err(|e| format!("failed to encode JPEG view variant: {e}"))?;
                Ok(Some((cursor.into_inner(), "image/jpeg")))
            }
        },
    ));

    match result {
        Ok(inner) => inner,
        Err(_) => Err("decoder panicked while generating archive view variant".to_string()),
    }
}

/// Generates a screen-sized high-quality display variant (JPEG Q88 or WebP if transparent)
/// when the source image width exceeds `target_width`. Returns `Ok(None)` when the original
/// is already small enough (`width <= target_width`) so the caller can serve the original file.
///
/// # Errors
///
/// Returns an error string if the image exceeds decode limits, cannot be decoded, or panics.
pub fn generate_view_variant_bytes(
    source_path: &Path,
    target_width: u32,
) -> Result<Option<(Vec<u8>, &'static str)>, String> {
    if target_width == 0 {
        return Ok(None);
    }
    if let Ok((orig_w, _orig_h)) = image::image_dimensions(source_path)
        && orig_w <= target_width
    {
        return Ok(None);
    }

    let path_buf = source_path.to_path_buf();
    let result = catch_unwind(AssertUnwindSafe(
        move || -> Result<Option<(Vec<u8>, &'static str)>, String> {
            let decoded = decode_raster_image(&path_buf)?;
            if decoded.width() <= target_width {
                return Ok(None);
            }
            let resized = decoded.thumbnail(target_width, u32::MAX);
            if has_real_transparency(&resized) {
                let mut cursor = Cursor::new(Vec::new());
                resized
                    .write_to(&mut cursor, ImageFormat::WebP)
                    .map_err(|e| format!("failed to encode WebP view variant: {e}"))?;
                Ok(Some((cursor.into_inner(), "image/webp")))
            } else {
                let rgb = resized.into_rgb8();
                let mut cursor = Cursor::new(Vec::with_capacity(64 * 1024));
                let mut encoder = JpegEncoder::new_with_quality(&mut cursor, VIEW_JPEG_QUALITY);
                encoder
                    .encode(
                        rgb.as_raw(),
                        rgb.width(),
                        rgb.height(),
                        image::ExtendedColorType::Rgb8,
                    )
                    .map_err(|e| format!("failed to encode JPEG view variant: {e}"))?;
                Ok(Some((cursor.into_inner(), "image/jpeg")))
            }
        },
    ));

    match result {
        Ok(inner) => inner,
        Err(_) => Err("decoder panicked while generating view variant".to_string()),
    }
}

fn generate_thumbnail_bytes(
    source_path: &Path,
    extension: &str,
    size: ThumbnailSize,
) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    let path_buf = source_path.to_path_buf();
    let ext = extension.to_ascii_lowercase();
    let max_dim = size.max_dimension();

    let result = catch_unwind(AssertUnwindSafe(
        move || -> Result<(Vec<u8>, &'static str, &'static str), String> {
            if ext == "avif" {
                let bytes = encode_avif_placeholder_jpeg(max_dim)?;
                return Ok((bytes, "image/jpeg", "jpg"));
            }

            let decoded = if ext == "gif" {
                decode_gif_first_frame(&path_buf)?
            } else if ext == "jpg" || ext == "jpeg" {
                decode_jpeg_for_thumbnail(&path_buf, max_dim)?
            } else {
                decode_raster_image(&path_buf)?
            };

            let prepared = crop_tall_webtoon_if_needed(decoded);

            let resized = if prepared.width() > max_dim || prepared.height() > max_dim {
                prepared.resize(max_dim, max_dim, FilterType::Triangle)
            } else {
                prepared
            };

            if has_real_transparency(&resized) {
                let mut cursor = Cursor::new(Vec::new());
                resized
                    .write_to(&mut cursor, ImageFormat::WebP)
                    .map_err(|e| format!("failed to encode WebP thumbnail: {e}"))?;
                Ok((cursor.into_inner(), "image/webp", "webp"))
            } else {
                let rgb = resized.into_rgb8();
                let mut cursor = Cursor::new(Vec::with_capacity(16 * 1024));
                let mut encoder = JpegEncoder::new_with_quality(&mut cursor, JPEG_THUMB_QUALITY);
                encoder
                    .encode(
                        rgb.as_raw(),
                        rgb.width(),
                        rgb.height(),
                        image::ExtendedColorType::Rgb8,
                    )
                    .map_err(|e| format!("failed to encode JPEG thumbnail: {e}"))?;
                Ok((cursor.into_inner(), "image/jpeg", "jpg"))
            }
        },
    ));

    match result {
        Ok(inner) => inner,
        Err(_) => Err("decoder panicked while processing image".to_string()),
    }
}

/// For very tall vertical strips (e.g. Webtoon panels with height/width > 2.0), crops the
/// top 2:3 portrait region before thumbnail resizing so the card preview remains sharp
/// instead of shrinking down to a blurry ~48px-wide strip.
fn crop_tall_webtoon_if_needed(decoded: DynamicImage) -> DynamicImage {
    let w = decoded.width();
    let h = decoded.height();
    if w > 0 && h > w.saturating_mul(2) {
        let target_h = u32::try_from((u64::from(w) * 3) / 2)
            .unwrap_or(h)
            .min(h)
            .max(1);
        decoded.crop_imm(0, 0, w, target_h)
    } else {
        decoded
    }
}

/// Checks whether a resized image actually contains at least one non-opaque pixel (`alpha < 255`).
fn has_real_transparency(image: &DynamicImage) -> bool {
    if !image.color().has_alpha() {
        return false;
    }
    match image {
        DynamicImage::ImageRgba8(rgba) => rgba
            .as_raw()
            .as_chunks::<4>()
            .0
            .iter()
            .any(|px| px[3] < 255),
        DynamicImage::ImageLumaA8(la) => {
            la.as_raw().as_chunks::<2>().0.iter().any(|px| px[1] < 255)
        }
        _ => image
            .to_rgba8()
            .as_raw()
            .as_chunks::<4>()
            .0
            .iter()
            .any(|px| px[3] < 255),
    }
}

/// Generates a lightweight JPEG placeholder thumbnail for AVIF sources so `/thumb` never
/// serves multi-megabyte full-resolution AVIF files.
fn encode_avif_placeholder_jpeg(max_dim: u32) -> Result<Vec<u8>, String> {
    let h = max_dim.max(32);
    let w = ((h * 3) / 4).max(24);
    let img = RgbImage::from_fn(w, h, |x, y| {
        let border = x < 2 || y < 2 || x + 2 >= w || y + 2 >= h;
        if border {
            Rgb([63, 63, 70])
        } else {
            let shade = 24u8.saturating_add(u8::try_from((y * 16) / h).unwrap_or(0));
            Rgb([shade, shade, shade.saturating_add(4)])
        }
    });
    let mut cursor = Cursor::new(Vec::with_capacity(2048));
    let mut encoder = JpegEncoder::new_with_quality(&mut cursor, JPEG_THUMB_QUALITY);
    encoder
        .encode(img.as_raw(), w, h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("failed to encode AVIF placeholder thumbnail: {e}"))?;
    Ok(cursor.into_inner())
}

fn shared_avif_placeholder_jpeg(size: ThumbnailSize) -> Result<Vec<u8>, String> {
    static GRID_PLACEHOLDER: OnceLock<Vec<u8>> = OnceLock::new();
    static MEDIUM_PLACEHOLDER: OnceLock<Vec<u8>> = OnceLock::new();
    static COMPACT_PLACEHOLDER: OnceLock<Vec<u8>> = OnceLock::new();
    let slot = match size {
        ThumbnailSize::Grid => &GRID_PLACEHOLDER,
        ThumbnailSize::Medium => &MEDIUM_PLACEHOLDER,
        ThumbnailSize::Compact => &COMPACT_PLACEHOLDER,
    };
    if let Some(cached) = slot.get() {
        return Ok(cached.clone());
    }
    let encoded = encode_avif_placeholder_jpeg(size.max_dimension())?;
    let _ = slot.set(encoded.clone());
    Ok(encoded)
}

/// Parses an ISOBMFF/AVIF header (first 64 KiB) to extract image dimensions from the `ispe`
/// (`ImageSpatialExtentsProperty`) box in pure Rust without any native AV1 decoder (SHI-145).
#[must_use]
pub fn extract_avif_dimensions_from_bytes(data: &[u8]) -> Option<(u32, u32)> {
    if data.len() < 12 || &data[4..8] != b"ftyp" {
        return None;
    }
    let ftyp_size = u32::from_be_bytes(data[0..4].try_into().ok()?) as usize;
    let ftyp_end = ftyp_size.min(data.len());
    if ftyp_end < 12 {
        return None;
    }
    let ftyp_payload = &data[8..ftyp_end];
    let is_avif_brand = ftyp_payload
        .windows(4)
        .any(|w| w == b"avif" || w == b"avis" || w == b"mif1");
    if !is_avif_brand {
        return None;
    }
    find_ispe_dimensions(data, 0)
}

fn find_ispe_dimensions(slice: &[u8], depth: usize) -> Option<(u32, u32)> {
    if depth > 6 {
        return None;
    }
    let mut pos = 0usize;
    let mut best: Option<(u32, u32)> = None;
    while pos + 8 <= slice.len() {
        let size32 = u32::from_be_bytes(slice[pos..pos + 4].try_into().ok()?);
        let box_type = &slice[pos + 4..pos + 8];
        let (header_len, box_size) = if size32 == 1 {
            if pos + 16 > slice.len() {
                break;
            }
            let size64 = u64::from_be_bytes(slice[pos + 8..pos + 16].try_into().ok()?);
            (16usize, usize::try_from(size64).ok()?)
        } else if size32 == 0 {
            (8usize, slice.len() - pos)
        } else {
            (8usize, size32 as usize)
        };
        if box_size < header_len || pos + box_size > slice.len() {
            break;
        }
        let body = &slice[pos + header_len..pos + box_size];
        if box_type == b"ispe" && body.len() >= 12 {
            // FullBox: 4 bytes (version + flags), then u32 width, u32 height
            let w = u32::from_be_bytes(body[4..8].try_into().ok()?);
            let h = u32::from_be_bytes(body[8..12].try_into().ok()?);
            if w > 0 && h > 0 && w <= MAX_DECODE_DIMENSION && h <= MAX_DECODE_DIMENSION {
                let area = u64::from(w) * u64::from(h);
                let best_area = best.map_or(0, |(bw, bh)| u64::from(bw) * u64::from(bh));
                if area > best_area {
                    best = Some((w, h));
                }
            }
        } else if box_type == b"meta" && body.len() > 4 {
            // `meta` is a FullBox (4-byte version/flags header before child boxes)
            if let Some(dims) = find_ispe_dimensions(&body[4..], depth + 1) {
                best = Some(dims);
            }
        } else if matches!(box_type, b"iprp" | b"ipco")
            && let Some(dims) = find_ispe_dimensions(body, depth + 1)
        {
            best = Some(dims);
        }
        pos += box_size;
    }
    best
}

fn extract_avif_dimensions_from_path(path: &Path) -> Option<(u32, u32)> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = vec![0u8; 64 * 1024];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    extract_avif_dimensions_from_bytes(&buf)
}

/// Safely reads image dimensions from file headers under `catch_unwind` so malformed
/// headers can never panic worker threads (SHI-59). Supports AVIF `ispe` boxes (SHI-145).
#[must_use]
pub fn safe_image_dimensions(path: &Path) -> Option<(u32, u32)> {
    let owned = path.to_path_buf();
    let std_dims = catch_unwind(AssertUnwindSafe(move || {
        image::image_dimensions(&owned).ok()
    }))
    .ok()
    .flatten();
    if std_dims.is_some() {
        return std_dims;
    }
    extract_avif_dimensions_from_path(path)
}

/// Reads image dimensions from an in-memory buffer (e.g. a decompressed CBZ/7z entry)
/// without decoding pixel data (SHI-146).
#[must_use]
pub fn safe_image_dimensions_from_bytes(bytes: &[u8]) -> Option<(u32, u32)> {
    catch_unwind(AssertUnwindSafe(|| {
        image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()?
            .into_dimensions()
            .ok()
    }))
    .ok()
    .flatten()
}

pub fn build_decoder_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_DIMENSION);
    limits.max_image_height = Some(MAX_DECODE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    limits
}

fn decode_gif_first_frame(path: &Path) -> Result<DynamicImage, String> {
    let file = fs::File::open(path).map_err(|e| format!("failed to open gif: {e}"))?;
    let mut decoder =
        GifDecoder::new(BufReader::new(file)).map_err(|e| format!("invalid gif header: {e}"))?;
    decoder
        .set_limits(build_decoder_limits())
        .map_err(|e| format!("gif exceeds limits: {e}"))?;
    let mut frames = decoder.into_frames();
    let first_frame = frames
        .next()
        .ok_or_else(|| "gif contains no frames".to_string())?
        .map_err(|e| format!("failed to decode first gif frame: {e}"))?;
    Ok(DynamicImage::ImageRgba8(first_frame.into_buffer()))
}

/// Extracts an embedded EXIF JPEG thumbnail from the first 64 KiB of a JPEG buffer if present (SHI-135).
#[must_use]
pub fn extract_exif_jpeg_thumbnail(jpeg_bytes: &[u8]) -> Option<&[u8]> {
    if jpeg_bytes.len() < 32 || jpeg_bytes[0] != 0xFF || jpeg_bytes[1] != 0xD8 {
        return None;
    }
    let scan_end = jpeg_bytes.len().min(64 * 1024);
    let mut pos = 2usize;
    while pos + 4 <= scan_end {
        if jpeg_bytes[pos] != 0xFF {
            break;
        }
        let marker = jpeg_bytes[pos + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        let seg_len = u16::from_be_bytes([jpeg_bytes[pos + 2], jpeg_bytes[pos + 3]]) as usize;
        if seg_len < 2 || pos + 2 + seg_len > scan_end {
            break;
        }
        if marker == 0xE1 && seg_len > 10 && &jpeg_bytes[pos + 4..pos + 10] == b"Exif\0\0" {
            let app1 = &jpeg_bytes[pos + 10..pos + 2 + seg_len];
            // Locate embedded SOI (FF D8 FF) and matching EOI (FF D9) inside APP1
            if let Some(soi) = app1.windows(3).position(|w| w == [0xFF, 0xD8, 0xFF])
                && let Some(eoi_rel) = app1[soi + 3..].windows(2).rposition(|w| w == [0xFF, 0xD9])
            {
                let end = soi + 3 + eoi_rel + 2;
                return Some(&app1[soi..end]);
            }
        }
        pos += 2 + seg_len;
    }
    None
}

fn decode_jpeg_for_thumbnail(path: &Path, max_dim: u32) -> Result<DynamicImage, String> {
    let raw = fs::read(path).map_err(|e| format!("failed to read jpeg: {e}"))?;
    // For compact/medium thumbnails, reuse embedded EXIF thumbnail when it is large enough (SHI-135)
    if max_dim <= MEDIUM_THUMB_DIMENSION
        && let Some(exif_thumb) = extract_exif_jpeg_thumbnail(&raw)
        && let Ok(mut reader) = ImageReader::new(Cursor::new(exif_thumb)).with_guessed_format()
    {
        reader.limits(build_decoder_limits());
        if let Ok(img) = reader.decode()
            && img.width().max(img.height()) >= max_dim
        {
            return Ok(img);
        }
    }
    let mut reader = ImageReader::new(Cursor::new(raw))
        .with_guessed_format()
        .map_err(|e| format!("failed to guess jpeg format: {e}"))?;
    reader.limits(build_decoder_limits());
    reader
        .decode()
        .map_err(|e| format!("failed to decode jpeg: {e}"))
}

fn decode_raster_image(path: &Path) -> Result<DynamicImage, String> {
    let raw = fs::read(path).map_err(|e| format!("failed to read image: {e}"))?;
    let mut reader = ImageReader::new(Cursor::new(raw))
        .with_guessed_format()
        .map_err(|e| format!("failed to guess image format: {e}"))?;
    reader.limits(build_decoder_limits());
    reader
        .decode()
        .map_err(|e| format!("failed to decode image: {e}"))
}

fn write_cache_atomic(cache_dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(cache_dir).map_err(|e| format!("failed to create cache dir: {e}"))?;
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        "{}.{}.{}.tmp",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("thumb"),
        std::process::id(),
        seq
    );
    let tmp_path: PathBuf = cache_dir.join(tmp_name);
    fs::write(&tmp_path, bytes).map_err(|e| format!("failed writing temp thumbnail: {e}"))?;
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed renaming temp thumbnail: {err}"));
    }
    Ok(())
}

/// Parses GIF block headers in streaming mode (skipping LZW sub-blocks via `seek_relative`
/// without decoding pixels or capping at 128 KiB) to accurately detect whether a GIF contains
/// at least two image frames.
#[must_use]
pub fn detect_animated_gif(path: &Path) -> bool {
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut reader = BufReader::with_capacity(8 * 1024, file);

    let mut header = [0u8; 13];
    if reader.read_exact(&mut header).is_err() {
        return false;
    }
    if &header[..6] != b"GIF89a" && &header[..6] != b"GIF87a" {
        return false;
    }

    // Skip Global Color Table if present (bit 7 of packed field at byte 10)
    let packed = header[10];
    if (packed & 0x80) != 0 {
        let gct_entries = 1i64 << ((packed & 0x07) + 1);
        if reader.seek_relative(gct_entries * 3).is_err() {
            return false;
        }
    }

    let mut frame_count = 0usize;
    let mut marker = [0u8; 1];

    loop {
        if reader.read_exact(&mut marker).is_err() {
            return false;
        }
        match marker[0] {
            // Image Descriptor
            0x2C => {
                frame_count += 1;
                if frame_count >= 2 {
                    return true;
                }
                let mut desc = [0u8; 9];
                if reader.read_exact(&mut desc).is_err() {
                    return false;
                }
                // Skip Local Color Table if present
                let lct_packed = desc[8];
                if (lct_packed & 0x80) != 0 {
                    let lct_entries = 1i64 << ((lct_packed & 0x07) + 1);
                    if reader.seek_relative(lct_entries * 3).is_err() {
                        return false;
                    }
                }
                // Skip LZW Minimum Code Size byte + compressed image data sub-blocks
                if reader.seek_relative(1).is_err() {
                    return false;
                }
                if !skip_gif_sub_blocks(&mut reader) {
                    return false;
                }
            }
            // Extension Introducer
            0x21 => {
                // Skip extension label byte + extension sub-blocks
                if reader.seek_relative(1).is_err() {
                    return false;
                }
                if !skip_gif_sub_blocks(&mut reader) {
                    return false;
                }
            }
            // Trailer (end of GIF stream)
            0x3B => return false,
            _ => return false,
        }
    }
}

fn skip_gif_sub_blocks<R: Read + Seek>(reader: &mut BufReader<R>) -> bool {
    let mut len_buf = [0u8; 1];
    loop {
        if reader.read_exact(&mut len_buf).is_err() {
            return false;
        }
        let block_len = len_buf[0];
        if block_len == 0 {
            return true;
        }
        if reader.seek_relative(i64::from(block_len)).is_err() {
            return false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Delay, Frame, Rgba, RgbaImage, codecs::gif::GifEncoder};
    use tempfile::tempdir;

    #[test]
    fn generates_caches_and_invalidates_lossy_jpeg_thumbnail_for_opaque_sources() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("thumbs");
        let img_path = dir.path().join("cover.png");

        let source = RgbaImage::from_pixel(800, 1200, Rgba([220, 40, 80, 255]));
        DynamicImage::ImageRgba8(source)
            .save_with_format(&img_path, ImageFormat::Png)
            .expect("save png");

        let size = fs::metadata(&img_path).expect("meta").len();
        let (bytes_1, mime_1) =
            get_or_create_thumbnail(&cache_dir, "img_1", &img_path, "png", size, 1_000)
                .expect("first thumbnail");
        assert_eq!(mime_1, "image/jpeg");
        assert!(bytes_1.starts_with(&[0xFF, 0xD8, 0xFF]));

        let decoded_thumb = image::load_from_memory(&bytes_1).expect("load jpeg");
        assert!(decoded_thumb.width() <= MAX_THUMB_DIMENSION);
        assert!(decoded_thumb.height() <= MAX_THUMB_DIMENSION);

        // Compact size (96 px) is cached independently and respects 96 px max dimension
        let (compact_bytes, compact_mime) = get_or_create_thumbnail_sized(
            &cache_dir,
            "img_1",
            &img_path,
            "png",
            size,
            1_000,
            ThumbnailSize::Compact,
        )
        .expect("compact thumbnail");
        assert_eq!(compact_mime, "image/jpeg");
        let decoded_compact = image::load_from_memory(&compact_bytes).expect("load compact");
        assert!(decoded_compact.width() <= COMPACT_THUMB_DIMENSION);
        assert!(decoded_compact.height() <= COMPACT_THUMB_DIMENSION);

        // Remove source file to prove second call hits disk cache with identical size+mtime
        fs::remove_file(&img_path).expect("remove source");
        let (bytes_2, mime_2) =
            get_or_create_thumbnail(&cache_dir, "img_1", &img_path, "png", size, 1_000)
                .expect("cached thumbnail");
        assert_eq!(mime_2, "image/jpeg");
        assert_eq!(bytes_1, bytes_2);

        // Changing modified_ms invalidates cache key (and fails now that source was removed)
        let invalidated =
            get_or_create_thumbnail(&cache_dir, "img_1", &img_path, "png", size, 2_000);
        assert!(invalidated.is_err());
    }

    #[test]
    fn preserves_transparency_using_webp_when_source_has_alpha_pixels() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("thumbs");
        let img_path = dir.path().join("transparent.png");

        let source = RgbaImage::from_fn(400, 400, |x, _y| {
            if x < 200 {
                Rgba([255, 40, 80, 0])
            } else {
                Rgba([255, 40, 80, 255])
            }
        });
        DynamicImage::ImageRgba8(source)
            .save_with_format(&img_path, ImageFormat::Png)
            .expect("save transparent png");

        let size = fs::metadata(&img_path).expect("meta").len();
        let (bytes, mime) =
            get_or_create_thumbnail(&cache_dir, "img_alpha", &img_path, "png", size, 1_000)
                .expect("alpha thumbnail");
        assert_eq!(mime, "image/webp");
        assert!(bytes.starts_with(b"RIFF"));

        let decoded = image::load_from_memory(&bytes).expect("load webp");
        assert!(decoded.color().has_alpha());
        assert!(has_real_transparency(&decoded));
    }

    #[test]
    fn never_serves_raw_avif_on_thumbnail_route_and_cleans_legacy_cache() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("thumbs");
        fs::create_dir_all(&cache_dir).expect("cache dir");

        // Seed legacy flat files + a sharded v2 cache file under a library subdirectory
        let legacy = cache_dir.join("deadbeef0123456789abcdef01234567.webp");
        let legacy_flat_v2 = cache_dir.join("v2_360_0123456789abcdef0123456789abcdef.jpg");
        let sharded_dir = cache_dir.join("lib_demo").join("01");
        fs::create_dir_all(&sharded_dir).expect("sharded dir");
        let modern = sharded_dir.join("v3_512_0123456789abcdef0123456789abcdef.jpg");
        fs::write(&legacy, b"legacy-lossless-webp").expect("write legacy");
        fs::write(&legacy_flat_v2, b"legacy-flat-v2").expect("write legacy flat v2");
        fs::write(&modern, b"v2-sharded-thumb").expect("write modern");

        let removed = cleanup_legacy_thumbnails(&cache_dir);
        assert_eq!(removed, 2);
        assert!(!legacy.exists());
        assert!(!legacy_flat_v2.exists());
        assert!(modern.exists());

        // AVIF produces a compact JPEG placeholder instead of returning raw AVIF bytes
        let avif_path = dir.path().join("sample.avif");
        let raw_avif = vec![0xAAu8; 512 * 1024];
        fs::write(&avif_path, &raw_avif).expect("write avif");

        let (thumb, mime) = get_or_create_thumbnail(
            &cache_dir,
            "img_avif",
            &avif_path,
            "avif",
            raw_avif.len() as u64,
            1_000,
        )
        .expect("avif thumb");
        assert_eq!(mime, "image/jpeg");
        assert!(thumb.starts_with(&[0xFF, 0xD8, 0xFF]));
        assert!(thumb.len() < 10_000);
        assert_ne!(thumb, raw_avif);
    }

    #[test]
    fn crops_tall_webtoon_strip_to_sharp_hidpi_thumbnail() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("thumbs");
        let webtoon_path = dir.path().join("webtoon_ch1.jpg");

        // Create an 800x6000 vertical Webtoon strip
        let img = RgbImage::from_fn(800, 6000, |x, y| {
            Rgb([
                u8::try_from(x % 256).unwrap_or(0),
                u8::try_from((y / 24) % 256).unwrap_or(0),
                128,
            ])
        });
        img.save_with_format(&webtoon_path, ImageFormat::Jpeg)
            .expect("save webtoon jpg");
        let meta = fs::metadata(&webtoon_path).expect("meta");

        let (bytes, mime) = get_or_create_thumbnail(
            &cache_dir,
            "img_webtoon",
            &webtoon_path,
            "jpg",
            meta.len(),
            2000,
        )
        .expect("generate webtoon thumb");
        assert_eq!(mime, "image/jpeg");
        assert!(
            bytes.len() < 64 * 1024,
            "thumbnail should remain lightweight"
        );

        let decoded = image::load_from_memory(&bytes).expect("decode thumb");
        assert!(
            decoded.width() >= 300,
            "expected sharp Webtoon thumbnail width >= 300px, got {}x{}",
            decoded.width(),
            decoded.height()
        );
        assert!(decoded.height() <= MAX_THUMB_DIMENSION);
    }

    #[test]
    fn extracts_first_frame_of_animated_gif_and_detects_animation() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("thumbs");
        let gif_path = dir.path().join("anim.gif");

        {
            let file = fs::File::create(&gif_path).expect("create gif");
            let mut encoder = GifEncoder::new(file);
            let f1 = Frame::from_parts(
                RgbaImage::from_pixel(64, 64, Rgba([255, 0, 0, 255])),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            let f2 = Frame::from_parts(
                RgbaImage::from_pixel(64, 64, Rgba([0, 255, 0, 255])),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            encoder.encode_frames(vec![f1, f2]).expect("encode gif");
        }

        assert!(detect_animated_gif(&gif_path));

        let size = fs::metadata(&gif_path).expect("meta").len();
        let (thumb, mime) =
            get_or_create_thumbnail(&cache_dir, "img_gif", &gif_path, "gif", size, 500)
                .expect("gif thumb");
        assert_eq!(mime, "image/jpeg");
        assert!(!thumb.is_empty());
    }

    #[test]
    fn detects_animated_gif_when_first_frame_exceeds_128_kib() {
        let dir = tempdir().expect("tempdir");
        let gif_path = dir.path().join("large_first_frame.gif");

        // Build a valid GIF89a whose first frame LZW payload exceeds 200 KiB
        // (well past the legacy 128 KiB scan limit), followed by a second frame.
        let mut bytes: Vec<u8> = Vec::with_capacity(220 * 1024);
        bytes.extend_from_slice(b"GIF89a");
        // Logical Screen Descriptor: 1x1, GCT flag=1, 2 colors (6 bytes GCT)
        bytes.extend_from_slice(&[1, 0, 1, 0, 0x80, 0, 0]);
        bytes.extend_from_slice(&[0, 0, 0, 255, 255, 255]);
        // Frame 1 descriptor + LZW min code size + 850 sub-blocks of 250 bytes (~212 KiB)
        bytes.extend_from_slice(&[0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2]);
        for _ in 0..850 {
            bytes.push(250);
            bytes.extend(std::iter::repeat_n(0x44u8, 250));
        }
        bytes.push(0); // end of Frame 1 sub-blocks
        // Frame 2 descriptor + tiny LZW block + trailer
        bytes.extend_from_slice(&[0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0, 0x3B]);

        fs::write(&gif_path, &bytes).expect("write large gif");
        assert!(bytes.len() > 200 * 1024);
        assert!(detect_animated_gif(&gif_path));

        // Single-frame GIF with >200 KiB payload must still return false
        let static_path = dir.path().join("large_static.gif");
        let mut static_bytes = bytes[..bytes.len() - 16].to_vec();
        static_bytes.push(0x3B);
        fs::write(&static_path, &static_bytes).expect("write large static gif");
        assert!(!detect_animated_gif(&static_path));
    }

    #[test]
    fn enforces_cache_size_limit_evicting_oldest_and_purges_library_cache() {
        let dir = tempdir().expect("tempdir");
        let thumbs_root = dir.path().join("thumbnails");
        let lib_a = library_cache_dir(&thumbs_root, "lib_alpha");
        let lib_b = library_cache_dir(&thumbs_root, "lib_beta");
        fs::create_dir_all(lib_a.join("aa")).expect("lib a shard");
        fs::create_dir_all(lib_b.join("bb")).expect("lib b shard");

        let oldest = lib_a.join("aa").join("v2_360_aa01.jpg");
        let middle = lib_a.join("aa").join("v2_360_aa02.jpg");
        let newest = lib_b.join("bb").join("v2_360_bb01.jpg");

        fs::write(&oldest, vec![1u8; 4_000]).expect("write oldest");
        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::write(&middle, vec![2u8; 4_000]).expect("write middle");
        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::write(&newest, vec![3u8; 4_000]).expect("write newest");

        // Total is 12,000 bytes; cap at 8,500 bytes -> must evict `oldest` only
        let evicted = enforce_cache_size_limit(&thumbs_root, 8_500);
        assert_eq!(evicted, 1);
        assert!(!oldest.exists());
        assert!(middle.exists());
        assert!(newest.exists());

        // Purging lib_alpha deletes `middle` while preserving `lib_beta`
        let purged = purge_library_thumbnails(&thumbs_root, "lib_alpha");
        assert_eq!(purged, 1);
        assert!(!middle.exists());
        assert!(!lib_a.exists());
        assert!(newest.exists());
    }

    #[test]
    fn rejects_corrupted_image_cleanly_without_panicking() {
        let dir = tempdir().expect("tempdir");
        let bad_path = dir.path().join("corrupt.png");
        fs::write(&bad_path, b"not-a-valid-png-stream").expect("write corrupt");

        let res = get_or_create_thumbnail(dir.path(), "bad", &bad_path, "png", 22, 1);
        assert!(res.is_err());
    }

    #[test]
    #[ignore = "benchmark for SHI-16 thumbnail pipeline"]
    fn bench_thumbnails_shi16() {
        use std::time::Instant;

        let dir = tempdir().expect("tempdir");
        let jpg_path = dir.path().join("page.jpg");
        let png_path = dir.path().join("page.png");
        let gif_path = dir.path().join("anim.gif");

        let make_img = |w: u32, h: u32, block: u32, noise_amp: u32| -> RgbImage {
            RgbImage::from_fn(w, h, |x, y| {
                let bx = x / block;
                let by = y / block;
                let mut state = (bx as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
                    ^ (by as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9);
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1);
                let n = ((state >> 33) as u32) % noise_amp.max(1);
                let grad_x = x * 220 / w;
                let grad_y = y * 220 / h;
                let border = if (x % 400 < 6) || (y % 600 < 6) {
                    30
                } else {
                    235
                };
                let r = ((grad_x + n) % 256).min(border) as u8;
                let g = ((grad_y + (n / 2)) % 256).min(border) as u8;
                let b = ((((grad_x + grad_y) / 2) + n) % 256).min(border) as u8;
                Rgb([r, g, b])
            })
        };

        DynamicImage::ImageRgb8(make_img(1200, 1800, 4, 48))
            .save_with_format(&jpg_path, ImageFormat::Jpeg)
            .expect("save jpg");
        DynamicImage::ImageRgb8(make_img(1200, 1800, 2, 32))
            .save_with_format(&png_path, ImageFormat::Png)
            .expect("save png");

        {
            let file = fs::File::create(&gif_path).expect("create gif");
            let mut encoder = GifEncoder::new(file);
            let f1 = Frame::from_parts(
                RgbaImage::from_fn(600, 900, |x, y| {
                    Rgba([((x * 255) / 600) as u8, ((y * 255) / 900) as u8, 120, 255])
                }),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            let f2 = Frame::from_parts(
                RgbaImage::from_pixel(600, 900, Rgba([40, 80, 200, 255])),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            encoder.encode_frames(vec![f1, f2]).expect("encode gif");
        }

        let cases = [
            ("JPEG", &jpg_path, "jpg"),
            ("PNG", &png_path, "png"),
            ("GIF", &gif_path, "gif"),
        ];

        let mut total_ms = 0.0_f64;
        let mut total_bytes = 0usize;

        for (label, path, ext) in cases {
            let src_kib = fs::metadata(path).expect("meta").len() as f64 / 1024.0;
            let mut sum_ms = 0.0_f64;
            let mut out_len = 0usize;
            for _ in 0..5 {
                let t0 = Instant::now();
                let (bytes, _mime, _ext) =
                    generate_thumbnail_bytes(path, ext, ThumbnailSize::Grid).expect("thumb");
                sum_ms += t0.elapsed().as_secs_f64() * 1000.0;
                out_len = bytes.len();
            }
            let avg_ms = sum_ms / 5.0;
            total_ms += avg_ms;
            total_bytes += out_len;
            println!(
                "{label} (src {src_kib:.1} KiB): avg={avg_ms:.1} ms, thumb={:.1} KiB",
                out_len as f64 / 1024.0
            );
        }

        println!(
            "AVERAGE: {:.1} ms, {:.1} KiB",
            total_ms / cases.len() as f64,
            (total_bytes as f64 / cases.len() as f64) / 1024.0
        );
    }

    #[test]
    fn enforces_cache_cap_continuously_during_session() {
        let dir = tempdir().expect("tempdir");
        let thumbs_root = dir.path().join("thumbs");
        let lib_cache = library_cache_dir(&thumbs_root, "lib_cap");
        fs::create_dir_all(&lib_cache).expect("create lib_cache");

        // Cap at 128 KiB and write 16 dummy thumbnails of 24 KiB each (384 KiB total)
        let cap_bytes = 128 * 1024u64;
        let payload = vec![0xABu8; 24 * 1024];
        for i in 0..16usize {
            let p = lib_cache.join(format!("thumb_{i:02}.jpg"));
            fs::write(&p, &payload).expect("write thumb");
            notify_thumbnail_written(&thumbs_root, payload.len() as u64, cap_bytes);
        }

        // Flush any remaining partial batch below threshold
        let _ = enforce_cache_size_limit(&thumbs_root, cap_bytes);
        let mut files = Vec::new();
        collect_cache_files(&thumbs_root, 0, &mut files);
        let final_bytes: u64 = files.iter().map(|(_, s, _)| *s).sum();
        assert!(
            final_bytes <= cap_bytes,
            "thumbnail cache exceeded session cap: {final_bytes} > {cap_bytes}"
        );
    }

    #[test]
    fn eviction_preserves_recently_read_thumbnail_via_access_log() {
        let dir = tempdir().expect("tempdir");
        let thumbs_root = dir.path().join("thumbnails");
        let lib_cache = library_cache_dir(&thumbs_root, "lib_lru");
        fs::create_dir_all(&lib_cache).expect("mkdir");

        // Create two files: `oldest` first, then `newer` after a short pause so `newer` has a higher mtime
        let oldest = lib_cache.join("oldest.jpg");
        let newer = lib_cache.join("newer.jpg");
        fs::write(&oldest, vec![1u8; 5_000]).expect("write oldest");
        std::thread::sleep(std::time::Duration::from_millis(30));
        fs::write(&newer, vec![2u8; 5_000]).expect("write newer");
        std::thread::sleep(std::time::Duration::from_millis(30));

        // Re-reading `oldest` records a fresh in-memory LRU timestamp (even if OS atime is disabled)
        record_thumbnail_access(&oldest);

        // Cap at 6,000 bytes -> must evict `newer` and keep `oldest`!
        let evicted = enforce_cache_size_limit(&thumbs_root, 6_000);
        assert_eq!(evicted, 1);
        assert!(
            oldest.exists(),
            "recently accessed thumbnail must be preserved"
        );
        assert!(
            !newer.exists(),
            "less recently accessed thumbnail must be evicted"
        );
    }

    #[test]
    fn extracts_avif_dimensions_from_ispe_box() {
        fn make_box(tag: &[u8; 4], body: &[u8]) -> Vec<u8> {
            let len = u32::try_from(8 + body.len()).expect("u32");
            let mut out = Vec::with_capacity(8 + body.len());
            out.extend_from_slice(&len.to_be_bytes());
            out.extend_from_slice(tag);
            out.extend_from_slice(body);
            out
        }

        let mut ispe_body = Vec::new();
        ispe_body.extend_from_slice(&[0, 0, 0, 0]);
        ispe_body.extend_from_slice(&1200u32.to_be_bytes());
        ispe_body.extend_from_slice(&1800u32.to_be_bytes());
        let ispe = make_box(b"ispe", &ispe_body);
        let ipco = make_box(b"ipco", &ispe);
        let iprp = make_box(b"iprp", &ipco);
        let mut meta_body = vec![0, 0, 0, 0];
        meta_body.extend_from_slice(&iprp);
        let meta = make_box(b"meta", &meta_body);
        let ftyp = make_box(b"ftyp", b"avif\0\0\0\0mif1avif");

        let mut avif = Vec::new();
        avif.extend_from_slice(&ftyp);
        avif.extend_from_slice(&meta);

        assert_eq!(
            extract_avif_dimensions_from_bytes(&avif),
            Some((1200, 1800))
        );

        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("page01.avif");
        fs::write(&path, &avif).expect("write avif");
        assert_eq!(safe_image_dimensions(&path), Some((1200, 1800)));
    }
}
