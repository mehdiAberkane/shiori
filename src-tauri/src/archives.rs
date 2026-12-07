use std::fs::File;
use std::io::Read;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveImageEntry {
    pub entry_index: usize,
    pub display_name: String,
    pub internal_name: String,
    pub extension: &'static str,
    pub uncompressed_bytes: u64,
}

/// Returns `true` for supported comic/image archive extensions (`.cbz`, `.zip`).
#[must_use]
pub fn is_supported_archive_extension(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "cbz" | "zip")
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
        if segment == ".." || segment == "__MACOSX" {
            return false;
        }
    }
    true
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

fn read_zip_entry_bytes_inner(archive_path: &Path, entry_index: usize) -> Result<Vec<u8>, String> {
    let file = File::open(archive_path).map_err(|e| format!("failed to open archive: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("invalid zip/cbz archive: {e}"))?;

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
        assert!(!is_safe_archive_entry_name("page\0.png"));
        assert!(is_safe_archive_entry_name("vol1/001.webp"));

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
}
