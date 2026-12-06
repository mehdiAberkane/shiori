use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use shiori_lib::catalog::{CatalogService, FolderPicker};

struct SinglePicker(Option<PathBuf>);
impl FolderPicker for SinglePicker {
    fn pick_folder(&self) -> Option<PathBuf> {
        self.0.clone()
    }
}

fn current_working_set_bytes() -> u64 {
    #[cfg(windows)]
    {
        let pid = std::process::id();
        let out = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                &format!("(Get-Process -Id {pid}).WorkingSet64"),
            ])
            .output();
        if let Ok(o) = out
            && let Ok(s) = String::from_utf8(o.stdout)
            && let Ok(v) = s.trim().parse::<u64>()
        {
            return v;
        }
    }
    0
}

fn create_tree(root: &Path, num_dirs: usize, files_per_dir: usize) {
    // 1x1 valid minimal PNG (67 bytes) and minimal animated GIF (76 bytes)
    let tiny_png: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    // Minimal 2-frame GIF (GIF89a)
    let tiny_gif: &[u8] = &[
        b'G', b'I', b'F', b'8', b'9', b'a', 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, 0x21,
        0xF9, 0x04, 0x00, 10, 0, 0, 0, 0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0, 0x21,
        0xF9, 0x04, 0x00, 10, 0, 0, 0, 0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0, 0x3B,
    ];

    use rayon::prelude::*;
    (0..num_dirs).into_par_iter().for_each(|d| {
        let dir = root
            .join(format!("Series_{:02}", d / 20))
            .join(format!("Chapter_{d:04}"));
        fs::create_dir_all(&dir).expect("mkdir");
        for f in 0..files_per_dir {
            if f % 100 == 0 {
                fs::write(dir.join(format!("{f:04}.gif")), tiny_gif).expect("write gif");
            } else {
                fs::write(dir.join(format!("{f:04}.png")), tiny_png).expect("write png");
            }
        }
    });
}

#[test]
#[ignore = "100k file scan benchmark run manually"]
fn bench_scan_100k_files() {
    let dir = tempfile::tempdir().expect("tempdir");
    let lib_root = dir.path().join("Lib100k");
    let data_dir = dir.path().join("data");
    fs::create_dir_all(&lib_root).expect("lib root");

    let t_gen = Instant::now();
    // 500 chapters * 200 images = 100,000 files (including 1,000 GIFs)
    create_tree(&lib_root, 500, 200);
    println!(
        "Generated 100,000 files in {} ms",
        t_gen.elapsed().as_millis()
    );

    let rss_before = current_working_set_bytes();
    let catalog =
        CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_root)))).expect("init");

    let t_scan = Instant::now();
    let summary = catalog
        .add_library_via_dialog()
        .expect("scan")
        .expect("picked");
    let scan_ms = t_scan.elapsed().as_millis();
    let rss_after = current_working_set_bytes();

    println!(
        "SCAN 100k: {} ms (reported {} ms) | images={} folders={} | RSS before={:.2} MiB, after={:.2} MiB, delta={:.2} MiB",
        scan_ms,
        summary.scan_duration_ms,
        summary.library.image_count,
        summary.library.folder_count,
        rss_before as f64 / (1024.0 * 1024.0),
        rss_after as f64 / (1024.0 * 1024.0),
        rss_after.saturating_sub(rss_before) as f64 / (1024.0 * 1024.0),
    );
    assert_eq!(summary.library.image_count, 100_000);
}
