use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

const MAX_FOLDER_NAME_LEN: usize = 200;
/// Maximum directory recursion depth for folder copy/count operations (SHI-59).
pub const MAX_COPY_DEPTH: usize = 64;

/// Resolves the absolute path to Windows PowerShell under `%SystemRoot%` so Shiori never
/// relies on `PATH` lookup when spawning `powershell.exe` (SHI-59).
#[must_use]
pub fn resolve_windows_powershell_path() -> PathBuf {
    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let candidate = system_root
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    if candidate.is_file() {
        candidate
    } else {
        PathBuf::from("powershell.exe")
    }
}
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON",
    "CONIN$",
    "CONOUT$",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "COM\u{00B9}",
    "COM\u{00B2}",
    "COM\u{00B3}",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
    "LPT\u{00B9}",
    "LPT\u{00B2}",
    "LPT\u{00B3}",
];

/// Converts Windows verbatim prefixes cleanly:
/// - `\\?\UNC\server\share\...` -> `\\server\share\...`
/// - `\\?\C:\...` -> `C:\...`
#[must_use]
pub fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| raw.strip_prefix(r"\\?\unc\"))
    {
        return format!(r"\\{rest}");
    }
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FolderOpMode {
    Copy,
    Move,
}

impl FolderOpMode {
    /// Parses `"copy"` or `"move"`.
    ///
    /// # Errors
    ///
    /// Returns an error string on unknown mode.
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "copy" => Ok(Self::Copy),
            "move" => Ok(Self::Move),
            _ => Err("invalid folder operation mode (expected 'copy' or 'move')".to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictPolicy {
    Rename,
    Skip,
    Cancel,
}

impl ConflictPolicy {
    /// Parses `"rename"`, `"skip"`, or `"cancel"`.
    ///
    /// # Errors
    ///
    /// Returns an error string on unknown policy.
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "rename" => Ok(Self::Rename),
            "skip" => Ok(Self::Skip),
            "cancel" => Ok(Self::Cancel),
            _ => {
                Err("invalid conflict policy (expected 'rename', 'skip', or 'cancel')".to_string())
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderOpResult {
    pub operation: String,
    pub source_folder_id: String,
    pub affected_library_ids: Vec<String>,
    pub files_processed: usize,
    pub skipped: bool,
    pub final_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderOpProgressEvent {
    pub operation: String,
    pub processed_files: usize,
    pub total_files: usize,
}

/// Abstraction over OS recycle bin / trash so destructive tests never touch the user's Recycle Bin
/// and production code never permanently deletes user folders or archives (`remove_dir_all`/`remove_file`).
pub trait TrashHandler: Send + Sync {
    /// Moves `dir` to the OS recycle bin / trash.
    ///
    /// # Errors
    ///
    /// Returns an error string if the directory cannot be moved to the trash.
    fn trash_dir(&self, dir: &Path) -> Result<(), String>;

    /// Moves a regular `file` (e.g. `.cbz`/`.7z`/`.zip`/`.pdf` archive) to the OS recycle bin / trash.
    ///
    /// # Errors
    ///
    /// Returns an error string if the file cannot be moved to the trash.
    fn trash_file(&self, file: &Path) -> Result<(), String>;
}

/// Native Windows Recycle Bin implementation using `Microsoft.VisualBasic.FileIO.FileSystem`
/// with the path passed strictly via environment variable (zero shell interpolation / injection).
pub struct NativeTrashHandler;

impl NativeTrashHandler {
    fn invoke_windows_recycle_bin(target: &Path, is_dir: bool) -> Result<(), String> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Command;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const DELETE_DIR_SCRIPT: &str = "Add-Type -AssemblyName Microsoft.VisualBasic; \
                 $t = $env:SHIORI_TRASH_TARGET; \
                 $ui = 'OnlyErrorDialogs'; \
                 try { \
                   $root = [System.IO.Path]::GetPathRoot($t); \
                   if ($root -and ($root.StartsWith('\\\\') -or ([System.IO.DriveInfo]::new($root).DriveType -ne [System.IO.DriveType]::Fixed))) { \
                     $ui = 'AllDialogs' \
                   } \
                 } catch { $ui = 'AllDialogs' }; \
                 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(\
                 $t, $ui, 'SendToRecycleBin')";
            const DELETE_FILE_SCRIPT: &str = "Add-Type -AssemblyName Microsoft.VisualBasic; \
                 $t = $env:SHIORI_TRASH_TARGET; \
                 $ui = 'OnlyErrorDialogs'; \
                 try { \
                   $root = [System.IO.Path]::GetPathRoot($t); \
                   if ($root -and ($root.StartsWith('\\\\') -or ([System.IO.DriveInfo]::new($root).DriveType -ne [System.IO.DriveType]::Fixed))) { \
                     $ui = 'AllDialogs' \
                   } \
                 } catch { $ui = 'AllDialogs' }; \
                 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(\
                 $t, $ui, 'SendToRecycleBin')";

            let clean = strip_windows_verbatim_prefix(target);
            // On removable/network volumes without a Windows Recycle Bin, `'OnlyErrorDialogs'`
            // silently deletes permanently. Use `'AllDialogs'` when DriveType is not `Fixed`
            // so Windows prompts for explicit confirmation before permanent deletion (SHI-58).
            let script = if is_dir {
                DELETE_DIR_SCRIPT
            } else {
                DELETE_FILE_SCRIPT
            };
            let output = Command::new(resolve_windows_powershell_path())
                .creation_flags(CREATE_NO_WINDOW)
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                .env("SHIORI_TRASH_TARGET", &clean)
                .output()
                .map_err(|e| format!("failed to invoke Windows Recycle Bin: {e}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!("Recycle Bin error: {}", stderr.trim()));
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = (target, is_dir);
            Err("native trash is only implemented on Windows".to_string())
        }
    }
}

impl TrashHandler for NativeTrashHandler {
    fn trash_dir(&self, dir: &Path) -> Result<(), String> {
        Self::invoke_windows_recycle_bin(dir, true)
    }

    fn trash_file(&self, file: &Path) -> Result<(), String> {
        Self::invoke_windows_recycle_bin(file, false)
    }
}

/// Validates a new single-segment folder name strictly against Windows & POSIX safety rules.
///
/// # Errors
///
/// Returns an error message explaining why the folder name is rejected.
pub fn validate_folder_name(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("folder name contains forbidden control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("folder name cannot be empty".to_string());
    }
    if trimmed.len() > MAX_FOLDER_NAME_LEN {
        return Err("folder name is too long".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("folder name cannot be '.' or '..'".to_string());
    }
    if raw.ends_with('.') || raw.ends_with(' ') || trimmed.ends_with('.') || trimmed.ends_with(' ')
    {
        return Err("folder name cannot end with a space or period on Windows".to_string());
    }
    for ch in trimmed.chars() {
        if ch.is_control() || matches!(ch, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') {
            return Err(format!("folder name contains forbidden character '{ch}'"));
        }
    }
    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or(trimmed)
        .trim_end_matches([' ', '.']);
    let upper = stem.to_uppercase();
    if WINDOWS_RESERVED_NAMES.contains(&upper.as_str()) {
        return Err(format!("'{trimmed}' is a reserved Windows device name"));
    }
    Ok(trimmed.to_string())
}

/// Strictly verifies that `dir_path` is a real directory (not a symlink or junction)
/// confined under `root` with zero symbolic links in any intermediate path component.
///
/// # Errors
///
/// Returns an error string if confinement or symlink checks fail.
pub fn verify_regular_dir_under_root(dir_path: &Path, root: &Path) -> Result<(), String> {
    let is_dir = verify_regular_entry_under_root(dir_path, root)?;
    if !is_dir {
        return Err("target path is not a regular directory".to_string());
    }
    Ok(())
}

/// Strictly verifies that `entry_path` is a real directory or regular file (never a symlink
/// or junction) confined under `root`, with zero symbolic links in any intermediate component.
/// Returns `Ok(true)` for a directory and `Ok(false)` for a regular file (e.g. `.cbz`/`.7z`).
///
/// # Errors
///
/// Returns an error string if confinement or symlink checks fail.
pub fn verify_regular_entry_under_root(entry_path: &Path, root: &Path) -> Result<bool, String> {
    if !entry_path.starts_with(root) {
        return Err("directory escapes authorized library root".to_string());
    }
    let root_meta = fs::symlink_metadata(root)
        .map_err(|_| "library root does not exist or is unreadable".to_string())?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err("library root is not a regular directory".to_string());
    }

    let rel = entry_path
        .strip_prefix(root)
        .map_err(|_| "directory escapes authorized library root".to_string())?;
    let components: Vec<Component<'_>> = rel.components().collect();
    if components.is_empty() {
        return Ok(true);
    }

    let mut cursor = root.to_path_buf();
    let last_idx = components.len() - 1;
    for (idx, comp) in components.into_iter().enumerate() {
        match comp {
            Component::Normal(part) => cursor.push(part),
            _ => return Err("directory path contains forbidden traversal component".to_string()),
        }
        let meta = fs::symlink_metadata(&cursor)
            .map_err(|_| "directory no longer exists on disk".to_string())?;
        if meta.file_type().is_symlink() {
            return Err("symbolic links and junctions are forbidden".to_string());
        }
        if idx < last_idx {
            if !meta.is_dir() {
                return Err("intermediate path component is not a directory".to_string());
            }
        } else if meta.is_dir() {
            return Ok(true);
        } else if meta.is_file() {
            return Ok(false);
        } else {
            return Err("symbolic links and junctions are forbidden".to_string());
        }
    }
    Ok(true)
}

/// Resolves a destination folder name inside `target_parent` according to `policy`.
/// Returns `Ok(None)` when `policy == ConflictPolicy::Skip` and the destination already exists.
///
/// # Errors
///
/// Returns an error if `policy == ConflictPolicy::Cancel` and destination exists.
pub fn resolve_destination_path(
    target_parent: &Path,
    desired_name: &str,
    policy: ConflictPolicy,
) -> Result<Option<(PathBuf, String)>, String> {
    let candidate = target_parent.join(desired_name);
    if !candidate.exists() {
        return Ok(Some((candidate, desired_name.to_string())));
    }

    match policy {
        ConflictPolicy::Cancel => Err(format!(
            "a folder named '{desired_name}' already exists in the destination"
        )),
        ConflictPolicy::Skip => Ok(None),
        ConflictPolicy::Rename => {
            for suffix in 2..=9_999usize {
                let next_name = format!("{desired_name} ({suffix})");
                let next_path = target_parent.join(&next_name);
                if !next_path.exists() {
                    return Ok(Some((next_path, next_name)));
                }
            }
            Err("could not find a free folder name after 9999 attempts".to_string())
        }
    }
}

/// Counts regular files recursively under `dir` without ever following symbolic links.
#[must_use]
pub fn count_regular_files_no_symlinks(dir: &Path) -> usize {
    count_regular_files_inner(dir, 0)
}

fn count_regular_files_inner(dir: &Path, depth: usize) -> usize {
    if depth >= MAX_COPY_DEPTH {
        return 0;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut count = 0usize;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            count += count_regular_files_inner(&entry.path(), depth + 1);
        } else if ft.is_file() {
            count += 1;
        }
    }
    count
}

/// Copies a directory tree recursively to `dst`, strictly skipping symbolic links,
/// enforcing [`MAX_COPY_DEPTH`], reporting file progress via `on_file`, and returning the number
/// of copied files.
///
/// # Errors
///
/// Returns an error if maximum depth is exceeded or any directory creation / file copy fails.
pub fn copy_dir_recursive_no_symlinks<F>(
    src: &Path,
    dst: &Path,
    processed: &mut usize,
    on_file: &F,
) -> Result<(), String>
where
    F: Fn(usize),
{
    copy_dir_recursive_inner(src, dst, processed, on_file, 0)
}

fn copy_dir_recursive_inner<F>(
    src: &Path,
    dst: &Path,
    processed: &mut usize,
    on_file: &F,
    depth: usize,
) -> Result<(), String>
where
    F: Fn(usize),
{
    if depth >= MAX_COPY_DEPTH {
        return Err(format!(
            "directory nesting exceeds maximum supported depth ({MAX_COPY_DEPTH})"
        ));
    }
    fs::create_dir_all(dst).map_err(|e| format!("failed to create destination directory: {e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("failed to read source directory: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("failed to read directory entry: {e}"))?;
        let ft = entry
            .file_type()
            .map_err(|e| format!("failed to inspect entry type: {e}"))?;
        if ft.is_symlink() {
            continue;
        }
        let child_src = entry.path();
        let child_dst = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_recursive_inner(&child_src, &child_dst, processed, on_file, depth + 1)?;
        } else if ft.is_file() {
            fs::copy(&child_src, &child_dst)
                .map_err(|e| format!("failed to copy file '{}': {e}", child_src.display()))?;
            *processed += 1;
            on_file(*processed);
        }
    }
    Ok(())
}

/// Moves `src` to `dst`: tries fast atomic `fs::rename` first, and falls back to verified
/// recursive copy + trashing the source on cross-volume moves (never deletes source if copy fails).
///
/// # Errors
///
/// Returns an error if move/copy fails.
pub fn move_dir_safe<F>(
    src: &Path,
    dst: &Path,
    trash: &dyn TrashHandler,
    on_file: &F,
) -> Result<usize, String>
where
    F: Fn(usize),
{
    let total = count_regular_files_no_symlinks(src);
    if fs::rename(src, dst).is_ok() {
        on_file(total);
        return Ok(total);
    }

    // Cross-volume fallback: copy completely and verify before sending source to trash
    let mut copied = 0usize;
    if let Err(err) = copy_dir_recursive_no_symlinks(src, dst, &mut copied, on_file) {
        return Err(format!(
            "cross-volume move aborted (source preserved): {err}"
        ));
    }
    trash
        .trash_dir(src)
        .map_err(|e| format!("copied to destination, but failed to trash source: {e}"))?;
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tempfile::tempdir;

    struct FakeTrash(Mutex<Vec<PathBuf>>);
    impl FakeTrash {
        fn new() -> Self {
            Self(Mutex::new(Vec::new()))
        }
    }
    impl TrashHandler for FakeTrash {
        fn trash_dir(&self, dir: &Path) -> Result<(), String> {
            self.0.lock().expect("lock").push(dir.to_path_buf());
            fs::remove_dir_all(dir).map_err(|e| e.to_string())
        }

        fn trash_file(&self, file: &Path) -> Result<(), String> {
            self.0.lock().expect("lock").push(file.to_path_buf());
            fs::remove_file(file).map_err(|e| e.to_string())
        }
    }

    #[test]
    fn validates_folder_names_strictly_against_windows_and_traversal_rules() {
        assert_eq!(
            validate_folder_name("Tome 12 - Arc Final").expect("valid"),
            "Tome 12 - Arc Final"
        );
        assert!(validate_folder_name("").is_err());
        assert!(validate_folder_name("   ").is_err());
        assert!(validate_folder_name("..").is_err());
        assert!(validate_folder_name("foo/bar").is_err());
        assert!(validate_folder_name("foo\\bar").is_err());
        assert!(validate_folder_name("CON").is_err());
        assert!(validate_folder_name("nul.txt").is_err());
        assert!(validate_folder_name("chapter?").is_err());
        assert!(validate_folder_name("trailing.").is_err());
        assert!(validate_folder_name("trailing ").is_err());
        // SHI-58: bypasses via trailing whitespace, NBSP, padded stems, and extended reserved names
        assert!(validate_folder_name("foo.\t").is_err());
        assert!(validate_folder_name("foo.\u{00A0}").is_err());
        assert!(validate_folder_name("CON .txt").is_err());
        assert!(validate_folder_name("CONIN$").is_err());
        assert!(validate_folder_name("CONOUT$").is_err());
        assert!(validate_folder_name("COM\u{00B9}").is_err());
        assert!(validate_folder_name("LPT\u{00B2}.cbz").is_err());

        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\nas\share\Manga")),
            r"\\nas\share\Manga"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Manga\Berserk")),
            r"C:\Manga\Berserk"
        );
    }

    #[test]
    fn resolves_conflicts_with_rename_skip_and_cancel_policies() {
        let dir = tempdir().expect("tempdir");
        fs::create_dir_all(dir.path().join("Ch1")).expect("ch1");

        assert!(resolve_destination_path(dir.path(), "Ch1", ConflictPolicy::Cancel).is_err());
        assert!(
            resolve_destination_path(dir.path(), "Ch1", ConflictPolicy::Skip)
                .expect("skip")
                .is_none()
        );

        let (renamed_path, renamed_name) =
            resolve_destination_path(dir.path(), "Ch1", ConflictPolicy::Rename)
                .expect("rename")
                .expect("some");
        assert_eq!(renamed_name, "Ch1 (2)");
        assert_eq!(renamed_path, dir.path().join("Ch1 (2)"));
    }

    #[test]
    fn copies_and_moves_directories_with_confinement_and_fake_trash() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path().join("Lib");
        let src = root.join("SeriesA").join("Ch1");
        let dst_parent = root.join("SeriesB");
        fs::create_dir_all(&src).expect("src");
        fs::create_dir_all(&dst_parent).expect("dst_parent");
        fs::write(src.join("01.png"), b"page1").expect("p1");
        fs::write(src.join("02.png"), b"page2").expect("p2");

        verify_regular_dir_under_root(&src, &root).expect("confined");
        assert!(verify_regular_dir_under_root(dir.path(), &root).is_err());

        // Recursive copy
        let copied_dst = dst_parent.join("Ch1");
        let mut count = 0usize;
        copy_dir_recursive_no_symlinks(&src, &copied_dst, &mut count, &|_| {}).expect("copy");
        assert_eq!(count, 2);
        assert!(copied_dst.join("01.png").exists());
        assert!(copied_dst.join("02.png").exists());

        // Move
        let trash = FakeTrash::new();
        let moved_dst = dst_parent.join("Ch1_moved");
        let moved = move_dir_safe(&src, &moved_dst, &trash, &|_| {}).expect("move");
        assert_eq!(moved, 2);
        assert!(!src.exists());
        assert!(moved_dst.join("02.png").exists());

        // Fake trash
        trash.trash_dir(&moved_dst).expect("trash");
        assert!(!moved_dst.exists());
        assert_eq!(trash.0.lock().expect("lock").len(), 1);
    }
}
