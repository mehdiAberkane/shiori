use std::fs;
use std::io::{BufReader, Cursor};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::codecs::gif::GifDecoder;
use image::codecs::jpeg::JpegEncoder;
use image::{
    AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, Rgb, RgbImage,
};
use sha2::{Digest, Sha256};

pub const MAX_THUMB_DIMENSION: u32 = 360;
pub const COMPACT_THUMB_DIMENSION: u32 = 96;
pub const MAX_SOURCE_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
pub const CACHE_VERSION_PREFIX: &str = "v2_";
const JPEG_THUMB_QUALITY: u8 = 78;
const MAX_DECODE_DIMENSION: u32 = 16_384;
const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbnailSize {
    /// Grid view cover/page thumbnail (~360 px max dimension).
    Grid,
    /// Compact list/tree thumbnail (~96 px max dimension, prepared for SHI-14).
    Compact,
}

impl ThumbnailSize {
    #[must_use]
    pub const fn max_dimension(self) -> u32 {
        match self {
            Self::Grid => MAX_THUMB_DIMENSION,
            Self::Compact => COMPACT_THUMB_DIMENSION,
        }
    }

    #[must_use]
    pub const fn cache_tag(self) -> &'static str {
        match self {
            Self::Grid => "360",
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

/// Removes legacy unversioned thumbnail files (e.g. old lossless `.webp` files from v1)
/// from `cache_dir` so disk space is reclaimed after upgrading to the v2 pipeline.
pub fn cleanup_legacy_thumbnails(cache_dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(cache_dir) else {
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
        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        if !name_str.starts_with(CACHE_VERSION_PREFIX) && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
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
    let jpg_cache_path = cache_dir.join(format!("{stem}.jpg"));
    if let Ok(existing) = fs::read(&jpg_cache_path)
        && !existing.is_empty()
    {
        return Some((existing, "image/jpeg"));
    }
    let webp_cache_path = cache_dir.join(format!("{stem}.webp"));
    if let Ok(existing) = fs::read(&webp_cache_path)
        && !existing.is_empty()
    {
        return Some((existing, "image/webp"));
    }
    None
}

/// Sized variant of [`get_or_create_thumbnail`] supporting both grid (`360px`) and compact (`96px`)
/// thumbnails.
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
    let (bytes, mime, cache_ext) = generate_thumbnail_bytes(source_path, extension, size)?;
    let target = cache_dir.join(format!("{stem}.{cache_ext}"));
    let _ = write_cache_atomic(cache_dir, &target, &bytes);

    Ok((bytes, mime))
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
            } else {
                decode_raster_image(&path_buf)?
            };

            let resized = if decoded.width() > max_dim || decoded.height() > max_dim {
                decoded.thumbnail(max_dim, max_dim)
            } else {
                decoded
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

fn build_decoder_limits() -> Limits {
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

fn decode_raster_image(path: &Path) -> Result<DynamicImage, String> {
    let file = fs::File::open(path).map_err(|e| format!("failed to open image: {e}"))?;
    let mut reader = ImageReader::new(BufReader::new(file))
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

/// Quickly inspects up to the first 128 KiB of a GIF file to detect whether it contains
/// more than one Graphics Control Extension, avoiding full pixel decoding during folder scans.
#[must_use]
pub fn detect_animated_gif_fast(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut buf = vec![0u8; 131_072];
    let Ok(read_len) = file.read(&mut buf) else {
        return false;
    };
    buf.truncate(read_len);
    if buf.len() < 13 || (&buf[..6] != b"GIF89a" && &buf[..6] != b"GIF87a") {
        return false;
    }

    let mut gce_count = 0usize;
    let mut idx = 13usize;
    while idx + 2 < buf.len() {
        if buf[idx] == 0x21 && buf[idx + 1] == 0xF9 && buf[idx + 2] == 0x04 {
            gce_count += 1;
            if gce_count >= 2 {
                return true;
            }
            idx += 8;
        } else {
            idx += 1;
        }
    }
    false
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

        // Seed legacy v1 cache file + a v2 cache file
        let legacy = cache_dir.join("deadbeef0123456789abcdef01234567.webp");
        let modern = cache_dir.join("v2_360_0123456789abcdef0123456789abcdef.jpg");
        fs::write(&legacy, b"legacy-lossless-webp").expect("write legacy");
        fs::write(&modern, b"v2-thumb").expect("write modern");

        let removed = cleanup_legacy_thumbnails(&cache_dir);
        assert_eq!(removed, 1);
        assert!(!legacy.exists());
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

        assert!(detect_animated_gif_fast(&gif_path));

        let size = fs::metadata(&gif_path).expect("meta").len();
        let (thumb, mime) =
            get_or_create_thumbnail(&cache_dir, "img_gif", &gif_path, "gif", size, 500)
                .expect("gif thumb");
        assert_eq!(mime, "image/jpeg");
        assert!(!thumb.is_empty());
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
}
