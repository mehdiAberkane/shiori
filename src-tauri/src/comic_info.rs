use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Hard cap on `ComicInfo.xml` size (256 KiB) to prevent memory exhaustion.
pub const MAX_COMIC_INFO_BYTES: usize = 256 * 1024;
const MAX_SHORT_FIELD_CHARS: usize = 200;
const MAX_SUMMARY_CHARS: usize = 1_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub writer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manga: Option<String>,
    /// `"rtl"` when `Manga` is `Yes` or `YesAndRightToLeft`, `"ltr"` when `No`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
}

impl ComicInfo {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.series.is_none()
            && self.number.is_none()
            && self.title.is_none()
            && self.writer.is_none()
            && self.summary.is_none()
            && self.manga.is_none()
            && self.year.is_none()
            && self.genre.is_none()
    }
}

/// Parses a `ComicInfo.xml` payload without DTD or custom entity expansion (SHI-67).
///
/// Rejects oversized payloads (> 256 KiB) and any document containing `<!DOCTYPE` or
/// `<!ENTITY` declarations (immune to XXE and Billion Laughs entity expansion bombs).
#[must_use]
pub fn parse_comic_info_xml(raw: &[u8]) -> Option<ComicInfo> {
    if raw.is_empty() || raw.len() > MAX_COMIC_INFO_BYTES {
        return None;
    }
    let text = std::str::from_utf8(raw).ok()?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);

    // Reject DTD / ENTITY declarations up front (anti-XXE & anti-Billion Laughs)
    let lower = text.to_ascii_lowercase();
    if lower.contains("<!doctype") || lower.contains("<!entity") {
        return None;
    }

    let series = extract_tag_text(text, &lower, "series", MAX_SHORT_FIELD_CHARS);
    let number = extract_tag_text(text, &lower, "number", 32);
    let title = extract_tag_text(text, &lower, "title", MAX_SHORT_FIELD_CHARS);
    let writer = extract_tag_text(text, &lower, "writer", MAX_SHORT_FIELD_CHARS)
        .or_else(|| extract_tag_text(text, &lower, "penciller", MAX_SHORT_FIELD_CHARS));
    let summary = extract_tag_text(text, &lower, "summary", MAX_SUMMARY_CHARS);
    let manga = extract_tag_text(text, &lower, "manga", 32);
    let genre = extract_tag_text(text, &lower, "genre", MAX_SHORT_FIELD_CHARS);
    let year = extract_tag_text(text, &lower, "year", 12).and_then(|s| s.parse::<u32>().ok());

    let reading_direction = manga.as_deref().and_then(|val| {
        if val.eq_ignore_ascii_case("yes") || val.eq_ignore_ascii_case("yesandrighttoleft") {
            Some("rtl".to_string())
        } else if val.eq_ignore_ascii_case("no") {
            Some("ltr".to_string())
        } else {
            None
        }
    });

    let info = ComicInfo {
        series,
        number,
        title,
        writer,
        summary,
        manga,
        reading_direction,
        year,
        genre,
    };
    if info.is_empty() { None } else { Some(info) }
}

fn extract_tag_text(
    original: &str,
    lower: &str,
    tag_name: &str,
    max_chars: usize,
) -> Option<String> {
    let open_prefix = format!("<{tag_name}");
    let close_tag = format!("</{tag_name}>");

    let mut search_from = 0usize;
    while let Some(rel_start) = lower[search_from..].find(&open_prefix) {
        let start = search_from + rel_start;
        let after_name = start + open_prefix.len();
        let next_byte = lower.as_bytes().get(after_name).copied()?;
        // Ensure exact tag name boundary (`>`, whitespace, or `/`)
        if !matches!(next_byte, b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/') {
            search_from = after_name;
            continue;
        }
        let open_end = lower[after_name..].find('>')? + after_name;
        // Self-closing tag `<Tag />`
        if lower[after_name..open_end].trim_end().ends_with('/') {
            return None;
        }
        let content_start = open_end + 1;
        let content_rel_end = lower[content_start..].find(&close_tag)?;
        let raw_content = &original[content_start..content_start + content_rel_end];
        let decoded = decode_basic_xml_entities(raw_content);
        let trimmed = decoded.trim();
        if trimmed.is_empty() {
            return None;
        }
        return Some(trimmed.chars().take(max_chars).collect());
    }
    None
}

fn decode_basic_xml_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn is_comic_info_entry_name(name: &str) -> bool {
    let normalized = name.replace('\\', "/");
    let trimmed = normalized.trim_start_matches("./");
    trimmed.eq_ignore_ascii_case("comicinfo.xml")
}

/// Reads and parses `ComicInfo.xml` from a `.cbz`/`.zip` or `.cb7`/`.7z` archive,
/// returning `None` if absent, oversized, or invalid.
#[must_use]
pub fn read_comic_info_from_archive(archive_path: &Path) -> Option<ComicInfo> {
    let ext = archive_path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "cbz" | "zip" => read_comic_info_from_zip(archive_path),
        "cb7" | "7z" => read_comic_info_from_7z(archive_path),
        _ => None,
    }
}

fn read_comic_info_from_zip(archive_path: &Path) -> Option<ComicInfo> {
    let file = File::open(archive_path).ok()?;
    let mut zip = zip::ZipArchive::new(file).ok()?;
    for idx in 0..zip.len().min(10_000) {
        let Ok(mut entry) = zip.by_index(idx) else {
            continue;
        };
        let Ok(entry_name) = entry.name() else {
            continue;
        };
        if entry.is_dir() || !is_comic_info_entry_name(entry_name.as_ref()) {
            continue;
        }
        if entry.size() > MAX_COMIC_INFO_BYTES as u64 {
            return None;
        }
        let mut buf = Vec::with_capacity(
            usize::try_from(entry.size())
                .unwrap_or(0)
                .min(MAX_COMIC_INFO_BYTES),
        );
        entry
            .by_ref()
            .take((MAX_COMIC_INFO_BYTES + 1) as u64)
            .read_to_end(&mut buf)
            .ok()?;
        return parse_comic_info_xml(&buf);
    }
    None
}

fn read_comic_info_from_7z(archive_path: &Path) -> Option<ComicInfo> {
    let file = File::open(archive_path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut reader = sevenz_rust2::ArchiveReader::new_with_memory_limit(
        file,
        sevenz_rust2::Password::empty(),
        crate::archives::MAX_7Z_MEMORY_LIMIT_KB,
    )
    .ok()?;
    if len == 0 {
        return None;
    }
    let mut found_bytes: Option<Vec<u8>> = None;
    let _ = reader.for_each_entries(|entry, entry_reader| {
        if !entry.is_directory() && is_comic_info_entry_name(entry.name()) {
            if entry.size() <= MAX_COMIC_INFO_BYTES as u64 {
                let mut buf = Vec::new();
                if entry_reader
                    .take((MAX_COMIC_INFO_BYTES + 1) as u64)
                    .read_to_end(&mut buf)
                    .is_ok()
                {
                    found_bytes = Some(buf);
                }
            }
            // Stop scanning remaining solid entries immediately
            return Ok(false);
        }
        Ok(true)
    });
    found_bytes.as_deref().and_then(parse_comic_info_xml)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;
    use zip::write::SimpleFileOptions;

    #[test]
    fn parses_valid_comic_info_xml_with_manga_rtl_direction() {
        let dir = tempdir().expect("tempdir");
        let cbz_path = dir.path().join("Berserk_T01.cbz");
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<ComicInfo>
  <Series>Berserk</Series>
  <Number>1</Number>
  <Title>The Black Swordsman &amp; Puck</Title>
  <Writer>Kentaro Miura</Writer>
  <Summary>Dark fantasy epic.</Summary>
  <Year>1990</Year>
  <Genre>Seinen, Dark Fantasy</Genre>
  <Manga>YesAndRightToLeft</Manga>
</ComicInfo>"#;

        {
            let file = File::create(&cbz_path).expect("create cbz");
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file("ComicInfo.xml", SimpleFileOptions::default())
                .expect("start xml");
            writer.write_all(xml.as_bytes()).expect("write xml");
            writer.finish().expect("finish cbz");
        }

        let info = read_comic_info_from_archive(&cbz_path).expect("parsed comic info");
        assert_eq!(info.series.as_deref(), Some("Berserk"));
        assert_eq!(info.number.as_deref(), Some("1"));
        assert_eq!(info.title.as_deref(), Some("The Black Swordsman & Puck"));
        assert_eq!(info.writer.as_deref(), Some("Kentaro Miura"));
        assert_eq!(info.summary.as_deref(), Some("Dark fantasy epic."));
        assert_eq!(info.year, Some(1990));
        assert_eq!(info.reading_direction.as_deref(), Some("rtl"));
    }

    #[test]
    fn ignores_billion_laughs_and_xxe_dtd_without_blocking() {
        let billion_laughs = br#"<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<ComicInfo><Series>&lol3;</Series></ComicInfo>"#;

        assert_eq!(parse_comic_info_xml(billion_laughs), None);

        let xxe = br#"<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<ComicInfo><Title>&xxe;</Title></ComicInfo>"#;
        assert_eq!(parse_comic_info_xml(xxe), None);
    }

    #[test]
    fn ignores_oversized_comic_info_xml() {
        let huge = vec![b' '; MAX_COMIC_INFO_BYTES + 16];
        assert_eq!(parse_comic_info_xml(&huge), None);
    }
}
