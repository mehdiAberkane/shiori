use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

const INDEX_MAGIC_V1: &[u8; 8] = b"SHIORI01";
const INDEX_MAGIC: &[u8; 8] = b"SHIORI02";
const INDEXES_DIR_NAME: &str = "indexes";
const MAX_PERSISTED_DIRS: usize = 500_000;
const MAX_PERSISTED_IMAGES_PER_DIR: usize = 1_000_000;
const MAX_STRING_BYTES: usize = 65_536;

const FLAG_IS_ANIMATED_GIF: u8 = 0b0000_0001;
const FLAG_HAS_DIMENSIONS: u8 = 0b0000_0010;
const FLAG_GIF_CHECKED: u8 = 0b0000_0100;
const FLAG_HAS_ARCHIVE_ENTRY: u8 = 0b0000_1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistedImage {
    pub id: String,
    pub name: String,
    pub extension: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub is_animated_gif: bool,
    pub gif_checked: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub archive_entry_index: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistedDir {
    pub folder_id: String,
    pub name: String,
    pub relative_path: String,
    pub dir_modified_ms: u64,
    pub added_at_ms: u64,
    pub images: Vec<PersistedImage>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistedLibraryIndex {
    pub library_id: String,
    pub dirs: Vec<PersistedDir>,
}

#[must_use]
pub fn library_index_path(data_dir: &Path, library_id: &str) -> PathBuf {
    data_dir
        .join(INDEXES_DIR_NAME)
        .join(format!("{library_id}.bin"))
}

/// Removes the persisted index file for a library if it exists.
pub fn remove_library_index(data_dir: &Path, library_id: &str) {
    let path = library_index_path(data_dir, library_id);
    let _ = fs::remove_file(path);
}

/// Persists a library index into a compact binary file atomically.
///
/// # Errors
///
/// Returns an error string if the target directory or file cannot be written.
pub fn save_library_index_atomic(
    data_dir: &Path,
    index: &PersistedLibraryIndex,
) -> Result<(), String> {
    let indexes_dir = data_dir.join(INDEXES_DIR_NAME);
    fs::create_dir_all(&indexes_dir)
        .map_err(|e| format!("failed to create indexes directory: {e}"))?;

    let target = library_index_path(data_dir, &index.library_id);
    static INDEX_TMP_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let seq = INDEX_TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = target.with_extension(format!("bin.{}.{seq}.tmp", std::process::id()));

    {
        let file = fs::File::create(&tmp)
            .map_err(|e| format!("failed to create temporary index file: {e}"))?;
        let mut writer = BufWriter::with_capacity(64 * 1024, file);
        encode_index(&mut writer, index)
            .map_err(|e| format!("failed to encode binary index: {e}"))?;
        writer
            .flush()
            .map_err(|e| format!("failed to flush binary index: {e}"))?;
    }

    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("failed to commit library index: {err}"));
    }

    Ok(())
}

/// Loads a persisted library index from disk. Returns `None` if the file is missing,
/// unreadable, corrupted, truncated, or uses an unsupported format version.
#[must_use]
pub fn load_library_index(data_dir: &Path, library_id: &str) -> Option<PersistedLibraryIndex> {
    let path = library_index_path(data_dir, library_id);
    let bytes = fs::read(path).ok()?;
    let decoded = decode_index(&bytes)?;
    if decoded.library_id != library_id {
        return None;
    }
    Some(decoded)
}

fn encode_index<W: Write>(w: &mut W, index: &PersistedLibraryIndex) -> std::io::Result<()> {
    w.write_all(INDEX_MAGIC)?;
    write_str(w, &index.library_id)?;
    write_u32(w, index.dirs.len())?;

    for dir in &index.dirs {
        write_str(w, &dir.folder_id)?;
        write_str(w, &dir.name)?;
        write_str(w, &dir.relative_path)?;
        w.write_all(&dir.dir_modified_ms.to_le_bytes())?;
        w.write_all(&dir.added_at_ms.to_le_bytes())?;
        write_u32(w, dir.images.len())?;

        for img in &dir.images {
            write_str(w, &img.id)?;
            write_str(w, &img.name)?;
            write_str(w, &img.extension)?;
            w.write_all(&img.size_bytes.to_le_bytes())?;
            w.write_all(&img.modified_ms.to_le_bytes())?;
            let mut flags = 0u8;
            if img.is_animated_gif {
                flags |= FLAG_IS_ANIMATED_GIF;
            }
            if img.width.is_some() && img.height.is_some() {
                flags |= FLAG_HAS_DIMENSIONS;
            }
            if img.gif_checked {
                flags |= FLAG_GIF_CHECKED;
            }
            if img.archive_entry_index.is_some() {
                flags |= FLAG_HAS_ARCHIVE_ENTRY;
            }
            w.write_all(&[flags])?;
            if let (Some(width), Some(height)) = (img.width, img.height) {
                w.write_all(&width.to_le_bytes())?;
                w.write_all(&height.to_le_bytes())?;
            }
            if let Some(entry_idx) = img.archive_entry_index {
                write_u32(w, entry_idx)?;
            }
        }
    }

    Ok(())
}

fn write_u32<W: Write>(w: &mut W, value: usize) -> std::io::Result<()> {
    let v = u32::try_from(value)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "count exceeds u32"))?;
    w.write_all(&v.to_le_bytes())
}

fn write_str<W: Write>(w: &mut W, s: &str) -> std::io::Result<()> {
    write_u32(w, s.len())?;
    w.write_all(s.as_bytes())
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn read_exact(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        if end > self.data.len() {
            return None;
        }
        let slice = &self.data[self.pos..end];
        self.pos = end;
        Some(slice)
    }

    fn read_u8(&mut self) -> Option<u8> {
        Some(self.read_exact(1)?[0])
    }

    fn read_u32(&mut self) -> Option<u32> {
        let bytes: [u8; 4] = self.read_exact(4)?.try_into().ok()?;
        Some(u32::from_le_bytes(bytes))
    }

    fn read_u64(&mut self) -> Option<u64> {
        let bytes: [u8; 8] = self.read_exact(8)?.try_into().ok()?;
        Some(u64::from_le_bytes(bytes))
    }

    fn read_string(&mut self) -> Option<String> {
        let len = usize::try_from(self.read_u32()?).ok()?;
        if len > MAX_STRING_BYTES {
            return None;
        }
        let slice = self.read_exact(len)?;
        std::str::from_utf8(slice).ok().map(ToOwned::to_owned)
    }
}

fn decode_index(bytes: &[u8]) -> Option<PersistedLibraryIndex> {
    let mut r = Reader::new(bytes);
    let magic = r.read_exact(INDEX_MAGIC.len())?;
    let has_added_at = if magic == INDEX_MAGIC {
        true
    } else if magic == INDEX_MAGIC_V1 {
        false
    } else {
        return None;
    };

    let library_id = r.read_string()?;
    let dir_count = usize::try_from(r.read_u32()?).ok()?;
    if dir_count > MAX_PERSISTED_DIRS {
        return None;
    }

    let mut dirs = Vec::with_capacity(dir_count.min(4096));
    for _ in 0..dir_count {
        let folder_id = r.read_string()?;
        let name = r.read_string()?;
        let relative_path = r.read_string()?;
        let dir_modified_ms = r.read_u64()?;
        let added_at_ms = if has_added_at {
            r.read_u64()?
        } else {
            dir_modified_ms
        };
        let img_count = usize::try_from(r.read_u32()?).ok()?;
        if img_count > MAX_PERSISTED_IMAGES_PER_DIR {
            return None;
        }

        let mut images = Vec::with_capacity(img_count.min(4096));
        for _ in 0..img_count {
            let id = r.read_string()?;
            let img_name = r.read_string()?;
            let extension = r.read_string()?;
            let size_bytes = r.read_u64()?;
            let modified_ms = r.read_u64()?;
            let flags = r.read_u8()?;
            let is_animated_gif = (flags & FLAG_IS_ANIMATED_GIF) != 0;
            let gif_checked =
                !extension.eq_ignore_ascii_case("gif") || (flags & FLAG_GIF_CHECKED) != 0;
            let (width, height) = if (flags & FLAG_HAS_DIMENSIONS) != 0 {
                (Some(r.read_u32()?), Some(r.read_u32()?))
            } else {
                (None, None)
            };
            let archive_entry_index = if (flags & FLAG_HAS_ARCHIVE_ENTRY) != 0 {
                Some(usize::try_from(r.read_u32()?).ok()?)
            } else {
                None
            };

            images.push(PersistedImage {
                id,
                name: img_name,
                extension,
                size_bytes,
                modified_ms,
                is_animated_gif,
                gif_checked,
                width,
                height,
                archive_entry_index,
            });
        }

        dirs.push(PersistedDir {
            folder_id,
            name,
            relative_path,
            dir_modified_ms,
            added_at_ms,
            images,
        });
    }

    // Reject trailing garbage bytes so partial/corrupted files are rebuilt cleanly
    if r.pos != bytes.len() {
        return None;
    }

    Some(PersistedLibraryIndex { library_id, dirs })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn roundtrips_persisted_index_and_rejects_corrupted_data() {
        let dir = tempdir().expect("tempdir");
        let index = PersistedLibraryIndex {
            library_id: "lib_abc123".to_string(),
            dirs: vec![PersistedDir {
                folder_id: "fld_1".to_string(),
                name: "Chapitre 1".to_string(),
                relative_path: "One Piece/Chapitre 1".to_string(),
                dir_modified_ms: 1_760_000_000_000,
                added_at_ms: 1_750_000_000_000,
                images: vec![
                    PersistedImage {
                        id: "img_1".to_string(),
                        name: "01.webp".to_string(),
                        extension: "webp".to_string(),
                        size_bytes: 123_456,
                        modified_ms: 1_760_000_000_123,
                        is_animated_gif: false,
                        gif_checked: true,
                        width: Some(800),
                        height: Some(1200),
                        archive_entry_index: None,
                    },
                    PersistedImage {
                        id: "img_2".to_string(),
                        name: "02.gif".to_string(),
                        extension: "gif".to_string(),
                        size_bytes: 654_321,
                        modified_ms: 1_760_000_000_456,
                        is_animated_gif: true,
                        gif_checked: true,
                        width: None,
                        height: None,
                        archive_entry_index: Some(7),
                    },
                ],
            }],
        };

        save_library_index_atomic(dir.path(), &index).expect("save index");
        let loaded = load_library_index(dir.path(), "lib_abc123").expect("load index");
        assert_eq!(loaded, index);

        // Wrong library id returns None
        assert!(load_library_index(dir.path(), "lib_other").is_none());

        // Corrupt bytes -> None (clean rebuild trigger)
        let path = library_index_path(dir.path(), "lib_abc123");
        fs::write(&path, b"SHIORI01\x00\x00\xff\xff").expect("write corrupt");
        assert!(load_library_index(dir.path(), "lib_abc123").is_none());

        // Invalid magic -> None
        fs::write(&path, b"NOTVALID").expect("write invalid magic");
        assert!(load_library_index(dir.path(), "lib_abc123").is_none());
    }

    #[test]
    fn decodes_legacy_shiori01_index_backward_compatibly() {
        let dir = tempdir().expect("tempdir");
        let indexes_dir = dir.path().join(INDEXES_DIR_NAME);
        fs::create_dir_all(&indexes_dir).expect("mkdir indexes");

        // Build a valid legacy SHIORI01 binary buffer (without per-dir added_at_ms)
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(INDEX_MAGIC_V1);
        write_str(&mut buf, "lib_legacy").expect("lib id");
        write_u32(&mut buf, 1).expect("dir count");
        write_str(&mut buf, "fld_legacy").expect("folder id");
        write_str(&mut buf, "Chapitre 42").expect("name");
        write_str(&mut buf, "Serie/Chapitre 42").expect("rel");
        buf.extend_from_slice(&1_760_000_000_000u64.to_le_bytes());
        write_u32(&mut buf, 1).expect("img count");
        write_str(&mut buf, "img_legacy").expect("img id");
        write_str(&mut buf, "001.jpg").expect("img name");
        write_str(&mut buf, "jpg").expect("ext");
        buf.extend_from_slice(&50_000u64.to_le_bytes());
        buf.extend_from_slice(&1_760_000_000_555u64.to_le_bytes());
        buf.push(FLAG_HAS_DIMENSIONS | FLAG_GIF_CHECKED);
        buf.extend_from_slice(&1000u32.to_le_bytes());
        buf.extend_from_slice(&1400u32.to_le_bytes());

        let path = library_index_path(dir.path(), "lib_legacy");
        fs::write(&path, &buf).expect("write v1 index");

        let loaded = load_library_index(dir.path(), "lib_legacy")
            .expect("legacy SHIORI01 index must load cleanly after upgrade");
        assert_eq!(loaded.library_id, "lib_legacy");
        assert_eq!(loaded.dirs.len(), 1);
        assert_eq!(loaded.dirs[0].folder_id, "fld_legacy");
        assert_eq!(loaded.dirs[0].name, "Chapitre 42");
        assert_eq!(loaded.dirs[0].dir_modified_ms, 1_760_000_000_000);
        assert_eq!(loaded.dirs[0].added_at_ms, 1_760_000_000_000);
        assert_eq!(loaded.dirs[0].images.len(), 1);
        assert_eq!(loaded.dirs[0].images[0].id, "img_legacy");
        assert_eq!(loaded.dirs[0].images[0].width, Some(1000));
        assert_eq!(loaded.dirs[0].images[0].height, Some(1400));
    }
}
