use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::models::{
    FolderEntry, ImageEntry, LibraryScanSummary, LibrarySummary, SUPPORTED_IMAGE_EXTENSIONS,
};
use crate::natural_sort::natural_cmp;
use crate::thumbnails::{detect_animated_gif_fast, get_or_create_thumbnail};

const LIBRARIES_FILE_NAME: &str = "libraries.json";
const THUMBNAILS_DIR_NAME: &str = "thumbnails";
const MAX_WARMED_COVERS_PER_SCAN: usize = 48;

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

#[derive(Debug, Clone)]
pub struct VerifiedImageRecord {
    pub entry: ImageEntry,
    pub absolute_path: PathBuf,
    pub library_root: PathBuf,
}

#[derive(Default)]
struct CatalogData {
    libraries: Vec<StoredLibrary>,
    summaries: HashMap<String, LibrarySummary>,
    folders_by_library: HashMap<String, Vec<FolderEntry>>,
    images_by_folder: HashMap<String, Vec<ImageEntry>>,
    images_by_id: HashMap<String, VerifiedImageRecord>,
}

pub struct CatalogService {
    data_dir: PathBuf,
    thumbnails_dir: PathBuf,
    picker: Box<dyn FolderPicker>,
    state: RwLock<CatalogData>,
}

impl CatalogService {
    /// Creates the catalog service rooted in `data_dir`, loading persisted libraries
    /// and scanning any available roots immediately.
    ///
    /// # Errors
    ///
    /// Returns an error if the data directory cannot be initialized.
    pub fn new(data_dir: PathBuf, picker: Box<dyn FolderPicker>) -> Result<Self, String> {
        fs::create_dir_all(&data_dir)
            .map_err(|e| format!("failed to create app data directory: {e}"))?;
        let thumbnails_dir = data_dir.join(THUMBNAILS_DIR_NAME);
        fs::create_dir_all(&thumbnails_dir)
            .map_err(|e| format!("failed to create thumbnails cache directory: {e}"))?;

        let stored = load_stored_libraries(&data_dir.join(LIBRARIES_FILE_NAME));
        let service = Self {
            data_dir,
            thumbnails_dir,
            picker,
            state: RwLock::new(CatalogData {
                libraries: stored.clone(),
                ..CatalogData::default()
            }),
        };

        for lib in stored {
            let _ = service.scan_stored_library(&lib, false);
        }

        Ok(service)
    }

    #[must_use]
    pub fn thumbnails_dir(&self) -> &Path {
        &self.thumbnails_dir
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
                        available: stored.canonical_root.is_dir(),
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

    /// Removes a library by its identifier and persists the updated list.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` does not exist or persistence fails.
    pub fn remove_library(&self, library_id: &str) -> Result<Vec<LibrarySummary>, String> {
        {
            let mut guard = self.state.write().expect("catalog state poisoned");
            let before = guard.libraries.len();
            guard.libraries.retain(|l| l.id != library_id);
            if guard.libraries.len() == before {
                return Err("unknown library identifier".to_string());
            }
            if let Some(folders) = guard.folders_by_library.remove(library_id) {
                for folder in folders {
                    if let Some(images) = guard.images_by_folder.remove(&folder.id) {
                        for img in images {
                            guard.images_by_id.remove(&img.id);
                        }
                    }
                }
            }
            guard.summaries.remove(library_id);
            save_stored_libraries_atomic(
                &self.data_dir.join(LIBRARIES_FILE_NAME),
                &guard.libraries,
            )?;
        }
        Ok(self.list_libraries())
    }

    /// Re-runs the multi-threaded scan for an existing library identifier.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` is unknown or its root is currently unavailable.
    pub fn rescan_library(&self, library_id: &str) -> Result<LibraryScanSummary, String> {
        let stored = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .libraries
                .iter()
                .find(|l| l.id == library_id)
                .cloned()
                .ok_or_else(|| "unknown library identifier".to_string())?
        };
        self.scan_stored_library(&stored, true)
    }

    /// Lists all indexed folders for a library in natural sort order.
    ///
    /// # Errors
    ///
    /// Returns an error if `library_id` is unknown.
    pub fn list_library_folders(&self, library_id: &str) -> Result<Vec<FolderEntry>, String> {
        let guard = self.state.read().expect("catalog state poisoned");
        if !guard.libraries.iter().any(|l| l.id == library_id) {
            return Err("unknown library identifier".to_string());
        }
        Ok(guard
            .folders_by_library
            .get(library_id)
            .cloned()
            .unwrap_or_default())
    }

    /// Lists all indexed images in a specific folder in natural sort order,
    /// lazily reading header-only dimensions (`width`/`height`) in parallel on
    /// first folder open and caching them in memory.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is unknown.
    pub fn list_folder_images(&self, folder_id: &str) -> Result<Vec<ImageEntry>, String> {
        let missing: Vec<(String, PathBuf, PathBuf, String)> = {
            let guard = self.state.read().expect("catalog state poisoned");
            let images = guard
                .images_by_folder
                .get(folder_id)
                .ok_or_else(|| "unknown folder identifier".to_string())?;

            images
                .iter()
                .filter(|img| img.width.is_none() || img.height.is_none())
                .filter_map(|img| {
                    let rec = guard.images_by_id.get(&img.id)?;
                    Some((
                        img.id.clone(),
                        rec.absolute_path.clone(),
                        rec.library_root.clone(),
                        img.extension.clone(),
                    ))
                })
                .collect()
        };

        if !missing.is_empty() {
            let measured: HashMap<String, (u32, u32)> = missing
                .par_iter()
                .filter_map(|(id, path, root, ext)| {
                    if ext.eq_ignore_ascii_case("avif") {
                        return None;
                    }
                    verify_regular_file_under_root(path, root).ok()?;
                    let (w, h) = image::image_dimensions(path).ok()?;
                    Some((id.clone(), (w, h)))
                })
                .collect();

            if !measured.is_empty() {
                let mut guard = self.state.write().expect("catalog state poisoned");
                if let Some(entries) = guard.images_by_folder.get_mut(folder_id) {
                    for entry in entries.iter_mut() {
                        if let Some(&(w, h)) = measured.get(&entry.id) {
                            entry.width = Some(w);
                            entry.height = Some(h);
                        }
                    }
                }
                for (id, (w, h)) in measured {
                    if let Some(rec) = guard.images_by_id.get_mut(&id) {
                        rec.entry.width = Some(w);
                        rec.entry.height = Some(h);
                    }
                }
            }
        }

        let guard = self.state.read().expect("catalog state poisoned");
        guard
            .images_by_folder
            .get(folder_id)
            .cloned()
            .ok_or_else(|| "unknown folder identifier".to_string())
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
        let record = {
            let guard = self.state.read().expect("catalog state poisoned");
            guard
                .images_by_id
                .get(image_id)
                .cloned()
                .ok_or(AccessError::NotFound)?
        };

        verify_regular_file_under_root(&record.absolute_path, &record.library_root)?;
        Ok(record)
    }

    fn register_and_scan_root(&self, chosen_root: &Path) -> Result<LibraryScanSummary, String> {
        let sym_meta = fs::symlink_metadata(chosen_root)
            .map_err(|_| "selected folder does not exist or cannot be read".to_string())?;
        if sym_meta.file_type().is_symlink() || !sym_meta.is_dir() {
            return Err("selected path must be a real directory, not a symbolic link".to_string());
        }

        let canonical_root = fs::canonicalize(chosen_root)
            .map_err(|e| format!("failed to canonicalize folder: {e}"))?;

        if is_filesystem_root(&canonical_root) {
            return Err("cannot add an entire drive root as a library".to_string());
        }

        let display_root = strip_verbatim_prefix(&canonical_root);
        let name = canonical_root
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| !n.is_empty())
            .unwrap_or(&display_root)
            .to_string();
        let id = hash_prefixed_id("lib", &display_root);
        let added_at_ms = now_epoch_ms();

        let stored = StoredLibrary {
            id,
            name,
            canonical_root: canonical_root.clone(),
            display_root,
            added_at_ms,
        };

        {
            let mut guard = self.state.write().expect("catalog state poisoned");
            for existing in &guard.libraries {
                if paths_overlap(&existing.canonical_root, &canonical_root) {
                    return Err(format!(
                        "folder overlaps with existing library '{}'",
                        existing.name
                    ));
                }
            }
            guard.libraries.push(stored.clone());
            save_stored_libraries_atomic(
                &self.data_dir.join(LIBRARIES_FILE_NAME),
                &guard.libraries,
            )?;
        }

        self.scan_stored_library(&stored, true)
    }

    fn scan_stored_library(
        &self,
        stored: &StoredLibrary,
        warm_thumbnails: bool,
    ) -> Result<LibraryScanSummary, String> {
        let started = Instant::now();

        let Ok(root_meta) = fs::symlink_metadata(&stored.canonical_root) else {
            let offline_summary = LibrarySummary {
                id: stored.id.clone(),
                name: stored.name.clone(),
                root_display: stored.display_root.clone(),
                available: false,
                folder_count: 0,
                image_count: 0,
                added_at_ms: stored.added_at_ms,
            };
            let mut guard = self.state.write().expect("catalog state poisoned");
            guard
                .summaries
                .insert(stored.id.clone(), offline_summary.clone());
            guard
                .folders_by_library
                .insert(stored.id.clone(), Vec::new());
            return Err("library folder is currently unavailable".to_string());
        };

        if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
            return Err("library root is no longer a regular directory".to_string());
        }

        // Collect all non-symlink directories under the library root without following links
        let mut dir_paths: Vec<PathBuf> = Vec::new();
        let walker = WalkDir::new(&stored.canonical_root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| !entry.path_is_symlink());

        for entry in walker.flatten() {
            if entry.file_type().is_dir() && !entry.path_is_symlink() {
                dir_paths.push(entry.into_path());
            }
        }

        // Scan each directory's direct image files in parallel using Rayon
        let root_ref = &stored.canonical_root;
        let lib_id_ref = &stored.id;

        let mut scanned_dirs: Vec<ScannedDir> = dir_paths
            .par_iter()
            .filter_map(|dir_path| scan_single_directory(root_ref, lib_id_ref, dir_path))
            .collect();

        scanned_dirs.sort_by(|a, b| natural_cmp(&a.relative_path, &b.relative_path));

        // Build parent/child relationships and roll up total_image_count & cover_image_id bottom-up
        let mut index_by_rel: HashMap<String, usize> = HashMap::with_capacity(scanned_dirs.len());
        for (idx, dir) in scanned_dirs.iter().enumerate() {
            index_by_rel.insert(dir.relative_path.clone(), idx);
        }

        let mut children_indices: Vec<Vec<usize>> = vec![Vec::new(); scanned_dirs.len()];
        let mut parent_ids: Vec<Option<String>> = vec![None; scanned_dirs.len()];

        for (idx, dir) in scanned_dirs.iter().enumerate() {
            if let Some(parent_rel) = parent_relative_path(&dir.relative_path)
                && let Some(&p_idx) = index_by_rel.get(&parent_rel)
            {
                parent_ids[idx] = Some(scanned_dirs[p_idx].folder_id.clone());
                children_indices[p_idx].push(idx);
            }
        }

        let mut total_counts: Vec<usize> = scanned_dirs.iter().map(|d| d.images.len()).collect();
        let mut covers: Vec<Option<String>> = scanned_dirs
            .iter()
            .map(|d| d.images.first().map(|img| img.entry.id.clone()))
            .collect();

        // Reverse order guarantees children are processed before parents because longer paths sort after parents
        let mut depth_order: Vec<usize> = (0..scanned_dirs.len()).collect();
        depth_order
            .sort_by_key(|&idx| std::cmp::Reverse(path_depth(&scanned_dirs[idx].relative_path)));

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

        let mut folder_entries: Vec<FolderEntry> = Vec::with_capacity(scanned_dirs.len());
        let mut images_by_folder: HashMap<String, Vec<ImageEntry>> =
            HashMap::with_capacity(scanned_dirs.len());
        let mut verified_records: HashMap<String, VerifiedImageRecord> = HashMap::new();
        let mut total_images = 0usize;

        for (idx, dir) in scanned_dirs.into_iter().enumerate() {
            let image_count = dir.images.len();
            total_images += image_count;

            // Keep root folder if it contains direct images or has no subfolders; otherwise include all folders with images/subfolders
            if total_counts[idx] == 0 && !dir.relative_path.is_empty() {
                continue;
            }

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
            };
            folder_entries.push(folder_entry);

            let mut entries = Vec::with_capacity(dir.images.len());
            for record in dir.images {
                entries.push(record.entry.clone());
                verified_records.insert(record.entry.id.clone(), record);
            }
            images_by_folder.insert(dir.folder_id, entries);
        }

        let thumbnails_warmed = if warm_thumbnails {
            let cover_targets: Vec<VerifiedImageRecord> = folder_entries
                .iter()
                .filter_map(|f| f.cover_image_id.as_ref())
                .filter_map(|cid| verified_records.get(cid).cloned())
                .take(MAX_WARMED_COVERS_PER_SCAN)
                .collect();

            let cache_dir = &self.thumbnails_dir;
            cover_targets
                .par_iter()
                .filter(|rec| {
                    get_or_create_thumbnail(
                        cache_dir,
                        &rec.entry.id,
                        &rec.absolute_path,
                        &rec.entry.extension,
                        rec.entry.size_bytes,
                        rec.entry.modified_ms,
                    )
                    .is_ok()
                })
                .count()
        } else {
            0
        };

        let non_empty_folders = folder_entries
            .iter()
            .filter(|f| f.image_count > 0 || f.relative_path.is_empty())
            .count();

        let library_summary = LibrarySummary {
            id: stored.id.clone(),
            name: stored.name.clone(),
            root_display: stored.display_root.clone(),
            available: true,
            folder_count: non_empty_folders,
            image_count: total_images,
            added_at_ms: stored.added_at_ms,
        };

        {
            let mut guard = self.state.write().expect("catalog state poisoned");
            if let Some(old_folders) = guard.folders_by_library.remove(&stored.id) {
                for old in old_folders {
                    if let Some(old_imgs) = guard.images_by_folder.remove(&old.id) {
                        for img in old_imgs {
                            guard.images_by_id.remove(&img.id);
                        }
                    }
                }
            }
            guard
                .summaries
                .insert(stored.id.clone(), library_summary.clone());
            guard
                .folders_by_library
                .insert(stored.id.clone(), folder_entries.clone());
            for (fid, imgs) in images_by_folder {
                guard.images_by_folder.insert(fid, imgs);
            }
            for (iid, rec) in verified_records {
                guard.images_by_id.insert(iid, rec);
            }
        }

        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok(LibraryScanSummary {
            library: library_summary,
            folders: folder_entries,
            scan_duration_ms: elapsed_ms,
            thumbnails_warmed,
        })
    }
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
    images: Vec<VerifiedImageRecord>,
}

fn scan_single_directory(root: &Path, library_id: &str, dir_path: &Path) -> Option<ScannedDir> {
    let rel_path = dir_path.strip_prefix(root).ok()?;
    let rel_norm = normalize_relative_path(rel_path);
    let name = dir_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let folder_id = hash_prefixed_id("fld", &format!("{library_id}:{rel_norm}"));

    let read_dir = fs::read_dir(dir_path).ok()?;
    let mut images: Vec<VerifiedImageRecord> = Vec::new();

    for entry in read_dir.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }
        let path = entry.path();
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

        let is_animated_gif = ext == "gif" && detect_animated_gif_fast(&path);
        let img_rel = if rel_norm.is_empty() {
            file_name.to_string()
        } else {
            format!("{rel_norm}/{file_name}")
        };
        let image_id = hash_prefixed_id("img", &format!("{library_id}:{img_rel}"));

        images.push(VerifiedImageRecord {
            entry: ImageEntry {
                id: image_id,
                folder_id: folder_id.clone(),
                library_id: library_id.to_string(),
                name: file_name.to_string(),
                extension: ext.to_string(),
                size_bytes,
                modified_ms,
                is_animated_gif,
                width: None,
                height: None,
            },
            absolute_path: path,
            library_root: root.to_path_buf(),
        });
    }

    images.sort_by(|a, b| natural_cmp(&a.entry.name, &b.entry.name));

    Some(ScannedDir {
        folder_id,
        name,
        relative_path: rel_norm,
        images,
    })
}

fn supported_extension(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?;
    SUPPORTED_IMAGE_EXTENSIONS
        .iter()
        .copied()
        .find(|candidate| candidate.eq_ignore_ascii_case(ext))
}

fn normalize_relative_path(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(s) => s.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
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

fn verify_regular_file_under_root(file_path: &Path, root: &Path) -> Result<(), AccessError> {
    if !file_path.starts_with(root) {
        return Err(AccessError::Forbidden);
    }

    // Verify no component between root and file_path was swapped with a symlink/junction
    let rel = file_path
        .strip_prefix(root)
        .map_err(|_| AccessError::Forbidden)?;
    let mut cursor = root.to_path_buf();
    let root_meta = fs::symlink_metadata(&cursor).map_err(|_| AccessError::NotFound)?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(AccessError::Forbidden);
    }

    for comp in rel.components() {
        match comp {
            Component::Normal(part) => cursor.push(part),
            _ => return Err(AccessError::Forbidden),
        }
        let meta = fs::symlink_metadata(&cursor).map_err(|_| AccessError::NotFound)?;
        if meta.file_type().is_symlink() {
            return Err(AccessError::Forbidden);
        }
    }

    let final_meta = fs::symlink_metadata(file_path).map_err(|_| AccessError::NotFound)?;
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
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

fn hash_prefixed_id(prefix: &str, input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(prefix.as_bytes());
    hasher.update(b":");
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(prefix.len() + 1 + 24);
    hex.push_str(prefix);
    hex.push('_');
    for byte in &digest[..12] {
        use std::fmt::Write;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn load_stored_libraries(file_path: &Path) -> Vec<StoredLibrary> {
    let Ok(raw) = fs::read_to_string(file_path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<StoredLibrary>>(&raw).unwrap_or_default()
}

fn save_stored_libraries_atomic(
    file_path: &Path,
    libraries: &[StoredLibrary],
) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(libraries)
        .map_err(|e| format!("failed to serialize libraries: {e}"))?;
    let tmp_path = file_path.with_extension("json.tmp");
    fs::write(&tmp_path, serialized).map_err(|e| format!("failed to write libraries tmp: {e}"))?;
    fs::rename(&tmp_path, file_path).map_err(|e| format!("failed to commit libraries.json: {e}"))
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
        assert!(added.thumbnails_warmed >= 2);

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
}
