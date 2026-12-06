use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::models::ReadingProgress;

const PROGRESS_FILE_NAME: &str = "reading-progress.json";
const PROGRESS_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedProgressFile {
    version: u32,
    entries: HashMap<String, ReadingProgress>,
}

/// Thread-safe persistent store for per-folder reading progress and read/unread status.
///
/// Writes are atomic (`.json.tmp` + `rename`), and corrupted files fall back cleanly to
/// an empty map so startup never fails.
pub struct ReadingProgressStore {
    file_path: PathBuf,
    entries: RwLock<HashMap<String, ReadingProgress>>,
}

impl ReadingProgressStore {
    /// Initializes the store in `data_dir` and loads any persisted reading progress.
    ///
    /// # Errors
    ///
    /// Returns an error if `data_dir` cannot be created.
    pub fn new(data_dir: &std::path::Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create progress data directory: {e}"))?;
        let file_path = data_dir.join(PROGRESS_FILE_NAME);
        let entries = load_entries(&file_path);
        Ok(Self {
            file_path,
            entries: RwLock::new(entries),
        })
    }

    /// Returns a snapshot of all recorded reading progress entries keyed by `folder_id`.
    #[must_use]
    pub fn list_all(&self) -> HashMap<String, ReadingProgress> {
        self.entries
            .read()
            .expect("reading progress lock poisoned")
            .clone()
    }

    /// Records the user's current page inside `folder_id`. Reaching the last page
    /// (`page_index + 1 >= total_pages`) automatically marks the folder as completed (`Lu`).
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or persisting to disk fails.
    pub fn update_progress(
        &self,
        folder_id: &str,
        page_index: usize,
        total_pages: usize,
    ) -> Result<ReadingProgress, String> {
        if folder_id.is_empty() {
            return Err("folder identifier cannot be empty".to_string());
        }
        let clamped_page = if total_pages > 0 {
            page_index.min(total_pages - 1)
        } else {
            0
        };
        let completed = total_pages > 0 && clamped_page + 1 >= total_pages;

        let entry = ReadingProgress {
            folder_id: folder_id.to_string(),
            last_page_index: clamped_page,
            total_pages,
            completed,
            updated_at_ms: now_epoch_ms(),
        };

        let snapshot = {
            let mut guard = self
                .entries
                .write()
                .expect("reading progress lock poisoned");
            guard.insert(folder_id.to_string(), entry.clone());
            guard.clone()
        };

        save_entries_atomic(&self.file_path, &snapshot)?;
        Ok(entry)
    }

    /// Manually marks a folder as read (`read = true`) or unread (`read = false`).
    /// Marking unread removes the progress entry so the folder returns to `Non lu`.
    ///
    /// # Errors
    ///
    /// Returns an error if `folder_id` is empty or persisting to disk fails.
    pub fn set_read_status(
        &self,
        folder_id: &str,
        total_pages: usize,
        read: bool,
    ) -> Result<Option<ReadingProgress>, String> {
        if folder_id.is_empty() {
            return Err("folder identifier cannot be empty".to_string());
        }

        let (result, snapshot) = {
            let mut guard = self
                .entries
                .write()
                .expect("reading progress lock poisoned");
            if read {
                let last_page_index = total_pages.saturating_sub(1);
                let entry = ReadingProgress {
                    folder_id: folder_id.to_string(),
                    last_page_index,
                    total_pages,
                    completed: true,
                    updated_at_ms: now_epoch_ms(),
                };
                guard.insert(folder_id.to_string(), entry.clone());
                (Some(entry), guard.clone())
            } else {
                guard.remove(folder_id);
                (None, guard.clone())
            }
        };

        save_entries_atomic(&self.file_path, &snapshot)?;
        Ok(result)
    }
}

fn load_entries(path: &std::path::Path) -> HashMap<String, ReadingProgress> {
    let Ok(raw) = fs::read_to_string(path) else {
        return HashMap::new();
    };
    let Ok(parsed) = serde_json::from_str::<PersistedProgressFile>(&raw) else {
        return HashMap::new();
    };
    if parsed.version != PROGRESS_SCHEMA_VERSION {
        return HashMap::new();
    }
    parsed.entries
}

fn save_entries_atomic(
    path: &std::path::Path,
    entries: &HashMap<String, ReadingProgress>,
) -> Result<(), String> {
    let payload = PersistedProgressFile {
        version: PROGRESS_SCHEMA_VERSION,
        entries: entries.clone(),
    };
    let serialized = serde_json::to_string(&payload)
        .map_err(|e| format!("failed to serialize reading progress: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serialized)
        .map_err(|e| format!("failed to write temporary reading progress: {e}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("failed to commit reading progress: {err}"));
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
    fn persists_restores_completes_and_toggles_folder_reading_progress() {
        let dir = tempdir().expect("tempdir");
        let store = ReadingProgressStore::new(dir.path()).expect("init store");

        // Mid-chapter progress -> in_progress (completed == false)
        let mid = store.update_progress("fld_ch1", 4, 20).expect("update mid");
        assert_eq!(mid.last_page_index, 4);
        assert_eq!(mid.total_pages, 20);
        assert!(!mid.completed);

        // Reaching last page -> completed == true
        let end = store
            .update_progress("fld_ch1", 19, 20)
            .expect("update end");
        assert_eq!(end.last_page_index, 19);
        assert!(end.completed);

        // Reload from disk restores persisted state
        let reloaded = ReadingProgressStore::new(dir.path()).expect("reload store");
        let all = reloaded.list_all();
        assert_eq!(all.get("fld_ch1").map(|p| p.completed), Some(true));
        assert_eq!(all.get("fld_ch1").map(|p| p.last_page_index), Some(19));

        // Manual unread removes entry
        let cleared = reloaded
            .set_read_status("fld_ch1", 20, false)
            .expect("mark unread");
        assert!(cleared.is_none());
        assert!(!reloaded.list_all().contains_key("fld_ch1"));

        // Manual read sets completed == true at last page
        let marked = reloaded
            .set_read_status("fld_ch2", 12, true)
            .expect("mark read")
            .expect("entry");
        assert!(marked.completed);
        assert_eq!(marked.last_page_index, 11);
    }

    #[test]
    fn survives_corrupted_progress_file_cleanly() {
        let dir = tempdir().expect("tempdir");
        fs::write(dir.path().join(PROGRESS_FILE_NAME), b"{corrupted json").expect("write");

        let store = ReadingProgressStore::new(dir.path()).expect("init with corrupt file");
        assert!(store.list_all().is_empty());
    }
}
