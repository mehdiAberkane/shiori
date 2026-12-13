use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use crate::archives::is_supported_archive_extension;
use crate::models::SUPPORTED_IMAGE_EXTENSIONS;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedExternalTarget {
    pub root_dir: PathBuf,
    pub target_image_name: Option<String>,
    pub target_archive_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalOpenEvent {
    pub library_id: String,
    pub folder_id: String,
    pub page_index: Option<usize>,
    pub is_temporary: bool,
    pub display_name: String,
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

fn is_filesystem_root(canonical_path: &Path) -> bool {
    canonical_path
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
        .count()
        == 0
}

fn is_unc_or_device_path(raw: &str) -> bool {
    raw.starts_with(r"\\") || raw.starts_with("//")
}

/// Checks whether a canonicalized path resolved to a UNC network share (for example,
/// a mapped Windows network drive `Z:\...` canonicalizes to `\\?\UNC\server\share\...`).
#[must_use]
pub fn is_canonical_unc_path(canonical: &Path) -> bool {
    let raw = canonical.to_string_lossy();
    raw.starts_with(r"\\?\UNC\") || raw.starts_with(r"\\?\unc\")
}

/// Extracts the first positional CLI argument (skipping `argv[0]`), ignoring empty entries.
#[must_use]
pub fn extract_first_cli_arg<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .skip(1)
        .map(|s| s.as_ref().trim().to_string())
        .find(|s| !s.is_empty())
}

/// Strictly validates an untrusted external path received from process CLI arguments or
/// native OS drag-and-drop events.
///
/// Rejects:
/// - CLI flags (`-...`) so no option is ever interpreted
/// - UNC network paths (`\\server\share`, `//server/share`) and device prefixes (`\\.\`, `\\?\`)
/// - NUL bytes, non-existent paths, symlinks / Windows NTFS reparse points
/// - Entire drive / filesystem roots (`C:\`, `/`)
/// - Unsupported file types
///
/// # Errors
///
/// Returns an error string explaining why the external path was rejected.
pub fn validate_external_open_arg(raw: &str) -> Result<ValidatedExternalTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("empty or invalid external path".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("CLI options are not accepted as external paths".to_string());
    }
    if is_unc_or_device_path(trimmed) {
        return Err("UNC network and device paths are rejected for security".to_string());
    }

    let path = Path::new(trimmed);
    let sym_meta =
        fs::symlink_metadata(path).map_err(|_| "external target does not exist".to_string())?;
    if is_reparse_point(&sym_meta) {
        return Err("symbolic links and NTFS junctions are not allowed".to_string());
    }

    if sym_meta.is_dir() {
        let canonical = fs::canonicalize(path)
            .map_err(|e| format!("failed to canonicalize external folder: {e}"))?;
        if is_canonical_unc_path(&canonical) {
            return Err("network share paths (including mapped drives) are rejected".to_string());
        }
        if is_filesystem_root(&canonical) {
            return Err("cannot open an entire drive root".to_string());
        }
        return Ok(ValidatedExternalTarget {
            root_dir: canonical,
            target_image_name: None,
            target_archive_name: None,
        });
    }

    if sym_meta.is_file() {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| "unsupported file without extension".to_string())?;
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "invalid external file name".to_string())?
            .to_string();

        let is_image = SUPPORTED_IMAGE_EXTENSIONS.contains(&ext.as_str());
        let is_archive = is_supported_archive_extension(&ext);
        if !is_image && !is_archive {
            return Err(format!("unsupported external file extension '.{ext}'"));
        }

        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or_else(|| "cannot resolve parent directory".to_string())?;
        let parent_meta = fs::symlink_metadata(parent)
            .map_err(|_| "parent directory does not exist".to_string())?;
        if is_reparse_point(&parent_meta) || !parent_meta.is_dir() {
            return Err("parent directory is not a regular directory".to_string());
        }
        let canonical_parent = fs::canonicalize(parent)
            .map_err(|e| format!("failed to canonicalize parent directory: {e}"))?;
        if is_canonical_unc_path(&canonical_parent) {
            return Err("network share paths (including mapped drives) are rejected".to_string());
        }
        if is_filesystem_root(&canonical_parent) {
            return Err("cannot open a file located directly at a drive root".to_string());
        }

        return Ok(ValidatedExternalTarget {
            root_dir: canonical_parent,
            target_image_name: if is_image {
                Some(file_name.clone())
            } else {
                None
            },
            target_archive_name: if is_archive { Some(file_name) } else { None },
        });
    }

    Err("external target must be a regular directory or supported image/archive file".to_string())
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;

    #[test]
    fn rejects_flags_unc_drive_root_missing_and_unsupported_files() {
        assert!(validate_external_open_arg("--help").is_err());
        assert!(validate_external_open_arg("-v").is_err());
        assert!(validate_external_open_arg(r"\\fileserver\share\manga").is_err());
        assert!(validate_external_open_arg("//fileserver/share/manga").is_err());
        assert!(is_canonical_unc_path(Path::new(
            r"\\?\UNC\fileserver\share\manga"
        )));
        assert!(!is_canonical_unc_path(Path::new(r"\\?\C:\Users\manga")));
        assert!(validate_external_open_arg(r"\\?\C:\Temp").is_err());

        let drive_root = if cfg!(windows) { r"C:\" } else { "/" };
        assert!(validate_external_open_arg(drive_root).is_err());

        let dir = tempdir().expect("tempdir");
        let missing = dir.path().join("does-not-exist");
        assert!(validate_external_open_arg(&missing.to_string_lossy()).is_err());

        let txt = dir.path().join("readme.txt");
        fs::write(&txt, b"hello").expect("write txt");
        assert!(validate_external_open_arg(&txt.to_string_lossy()).is_err());
    }

    #[test]
    fn accepts_real_directory_and_image_file_resolving_parent() {
        let dir = tempdir().expect("tempdir");
        let chapter = dir.path().join("Chapitre 1");
        fs::create_dir_all(&chapter).expect("create chapter");
        let page = chapter.join("01.png");
        fs::write(&page, b"fake-png").expect("write png");

        let dir_target =
            validate_external_open_arg(&chapter.to_string_lossy()).expect("valid directory");
        assert_eq!(
            dir_target.root_dir,
            fs::canonicalize(&chapter).expect("canon")
        );
        assert!(dir_target.target_image_name.is_none());

        let img_target = validate_external_open_arg(&page.to_string_lossy()).expect("valid image");
        assert_eq!(
            img_target.root_dir,
            fs::canonicalize(&chapter).expect("canon")
        );
        assert_eq!(img_target.target_image_name.as_deref(), Some("01.png"));
    }

    #[cfg(windows)]
    #[test]
    fn rejects_windows_ntfs_junction_as_external_target() {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        let dir = tempdir().expect("tempdir");
        let real = dir.path().join("RealManga");
        let junction = dir.path().join("JunctionManga");
        fs::create_dir_all(&real).expect("real");

        let status = Command::new("cmd")
            .creation_flags(0x0800_0000)
            .args([
                "/C",
                "mklink",
                "/J",
                &junction.to_string_lossy(),
                &real.to_string_lossy(),
            ])
            .status()
            .expect("mklink /J");
        assert!(status.success());

        assert!(validate_external_open_arg(&junction.to_string_lossy()).is_err());
    }
}
