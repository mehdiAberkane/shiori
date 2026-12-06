use std::fs;
use std::io::{BufReader, Cursor};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::codecs::gif::GifDecoder;
use image::imageops::FilterType;
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use sha2::{Digest, Sha256};

pub const MAX_THUMB_DIMENSION: u32 = 360;
pub const MAX_SOURCE_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_DECODE_DIMENSION: u32 = 16_384;
const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Computes the deterministic cache filename (`<sha256-prefix>.webp`) for a thumbnail,
/// keyed on image identifier, byte size, and modification timestamp so modified files
/// automatically invalidate stale cached thumbnails.
#[must_use]
pub fn cache_filename_for(image_id: &str, size_bytes: u64, modified_ms: u64) -> String {
    let mut hasher = Sha256::new();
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
    format!("{hex}.webp")
}

/// Returns cached WebP thumbnail bytes (or creates and caches them atomically).
/// For `.avif` files (decoded natively on GPU by WebView2), returns raw AVIF bytes directly.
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
    if size_bytes == 0 {
        return Err("image file is empty".to_string());
    }
    if size_bytes > MAX_SOURCE_IMAGE_BYTES {
        return Err("image file exceeds maximum allowed size".to_string());
    }

    if extension.eq_ignore_ascii_case("avif") {
        let raw = fs::read(source_path).map_err(|e| format!("failed to read avif file: {e}"))?;
        return Ok((raw, "image/avif"));
    }

    let cache_name = cache_filename_for(image_id, size_bytes, modified_ms);
    let cache_path = cache_dir.join(cache_name);

    if let Ok(existing) = fs::read(&cache_path)
        && !existing.is_empty()
    {
        return Ok((existing, "image/webp"));
    }

    let webp_bytes = generate_webp_thumbnail(source_path, extension)?;
    let _ = write_cache_atomic(cache_dir, &cache_path, &webp_bytes);

    Ok((webp_bytes, "image/webp"))
}

fn generate_webp_thumbnail(source_path: &Path, extension: &str) -> Result<Vec<u8>, String> {
    let path_buf = source_path.to_path_buf();
    let ext = extension.to_ascii_lowercase();

    let result = catch_unwind(AssertUnwindSafe(move || -> Result<Vec<u8>, String> {
        let decoded = if ext == "gif" {
            decode_gif_first_frame(&path_buf)?
        } else {
            decode_raster_image(&path_buf)?
        };

        let resized =
            if decoded.width() > MAX_THUMB_DIMENSION || decoded.height() > MAX_THUMB_DIMENSION {
                decoded.resize(
                    MAX_THUMB_DIMENSION,
                    MAX_THUMB_DIMENSION,
                    FilterType::Triangle,
                )
            } else {
                decoded
            };

        let mut cursor = Cursor::new(Vec::new());
        resized
            .write_to(&mut cursor, ImageFormat::WebP)
            .map_err(|e| format!("failed to encode WebP thumbnail: {e}"))?;
        Ok(cursor.into_inner())
    }));

    match result {
        Ok(inner) => inner,
        Err(_) => Err("decoder panicked while processing image".to_string()),
    }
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
/// more than one image descriptor (`0x2C`), avoiding full pixel decoding during folder scans.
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

    // Count Graphics Control Extensions (0x21 0xF9 0x04) as a fast, reliable heuristic
    // in GIF89a streams without decompressing LZW blocks.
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
    fn generates_caches_and_invalidates_webp_thumbnail() {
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
        assert_eq!(mime_1, "image/webp");
        assert!(bytes_1.starts_with(b"RIFF"));

        let decoded_thumb = image::load_from_memory(&bytes_1).expect("load webp");
        assert!(decoded_thumb.width() <= MAX_THUMB_DIMENSION);
        assert!(decoded_thumb.height() <= MAX_THUMB_DIMENSION);

        // Remove source file to prove second call hits disk cache with identical size+mtime
        fs::remove_file(&img_path).expect("remove source");
        let (bytes_2, mime_2) =
            get_or_create_thumbnail(&cache_dir, "img_1", &img_path, "png", size, 1_000)
                .expect("cached thumbnail");
        assert_eq!(mime_2, "image/webp");
        assert_eq!(bytes_1, bytes_2);

        // Changing modified_ms invalidates cache key (and fails now that source was removed)
        let invalidated =
            get_or_create_thumbnail(&cache_dir, "img_1", &img_path, "png", size, 2_000);
        assert!(invalidated.is_err());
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
        assert_eq!(mime, "image/webp");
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
}
