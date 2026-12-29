use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::Instant;

use image::{
    Delay, DynamicImage, Frame, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage,
    codecs::gif::GifEncoder,
};
use rayon::prelude::*;
use serde::Serialize;
use shiori_lib::archives::{inspect_archive, read_archive_entry_bytes};
use shiori_lib::catalog::{CatalogService, FolderPicker};
use shiori_lib::protocol::handle_protocol_request;
use shiori_lib::thumbnails::{ThumbnailSize, get_or_create_thumbnail_sized};
use tempfile::tempdir;
use zip::write::SimpleFileOptions;

struct SinglePicker(Option<PathBuf>);
impl FolderPicker for SinglePicker {
    fn pick_folder(&self) -> Option<PathBuf> {
        self.0.clone()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchMetric {
    name: &'static str,
    duration_ms: f64,
    baseline_ms: f64,
    regression_pct: f64,
    status: &'static str,
    detail: String,
}

fn record_metric(
    name: &'static str,
    duration_ms: f64,
    baseline_ms: f64,
    detail: String,
) -> BenchMetric {
    let regression_pct = if baseline_ms > 0.0 {
        ((duration_ms - baseline_ms) / baseline_ms) * 100.0
    } else {
        0.0
    };
    let status = if regression_pct > 30.0 {
        "REGRESSION (>30%)"
    } else {
        "OK"
    };
    BenchMetric {
        name,
        duration_ms,
        baseline_ms,
        regression_pct,
        status,
        detail,
    }
}

#[test]
#[ignore = "CI indicative performance benchmark (SHI-27 / SHI-61)"]
fn ci_perf_benchmarks() {
    let workspace = tempdir().expect("workspace");
    let lib_root = workspace.path().join("Lib10k");
    let data_dir = workspace.path().join("data");
    fs::create_dir_all(&lib_root).expect("lib root");

    let tiny_png: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    let mut metrics: Vec<BenchMetric> = Vec::new();

    // 1. Initial scan benchmark: 100 chapters * 100 images = 10,000 files
    (0..100usize).into_par_iter().for_each(|d| {
        let dir = lib_root.join(format!("Chapter_{d:03}"));
        fs::create_dir_all(&dir).expect("mkdir");
        for f in 0..100usize {
            fs::write(dir.join(format!("{f:03}.png")), tiny_png).expect("write png");
        }
    });

    let catalog = CatalogService::new(data_dir.clone(), Box::new(SinglePicker(Some(lib_root))))
        .expect("init");
    let t_scan = Instant::now();
    let scan = catalog
        .add_library_via_dialog()
        .expect("scan")
        .expect("picked");
    let scan_ms = t_scan.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(scan.library.image_count, 10_000);
    metrics.push(record_metric(
        "Scan initial 10k fichiers",
        scan_ms,
        8_000.0,
        "10 000 images / 100 chapitres".to_string(),
    ));

    // 2. Incremental no-op rescan
    let t_rescan = Instant::now();
    let _ = catalog
        .rescan_library(&scan.library.id)
        .expect("incremental rescan");
    let rescan_ms = t_rescan.elapsed().as_secs_f64() * 1000.0;
    metrics.push(record_metric(
        "Rescan incrémental 10k (no-op)",
        rescan_ms,
        2_500.0,
        "mtime cache hit".to_string(),
    ));

    // 3. Deferred startup + background hydration
    drop(catalog);
    let t_start = Instant::now();
    let deferred =
        CatalogService::new_deferred(data_dir, Box::new(SinglePicker(None))).expect("new_deferred");
    let start_ms = t_start.elapsed().as_secs_f64() * 1000.0;
    metrics.push(record_metric(
        "Démarrage différé (avant fenêtre)",
        start_ms,
        50.0,
        "CatalogService::new_deferred".to_string(),
    ));

    let t_hydrate = Instant::now();
    deferred.hydrate_persisted_indexes(|_| {});
    let hydrate_ms = t_hydrate.elapsed().as_secs_f64() * 1000.0;
    metrics.push(record_metric(
        "Hydratation index binaire 10k",
        hydrate_ms,
        400.0,
        "background hydrate".to_string(),
    ));

    // 4. Realistic 2000x3000 manga scans: thumbnails + /view vs /image
    let thumbs_dir = workspace.path().join("thumbs_bench");
    let scan_lib = workspace.path().join("RealisticScans");
    fs::create_dir_all(&scan_lib).expect("scan_lib");
    let make_rgb = |w: u32, h: u32| -> RgbImage {
        RgbImage::from_fn(w, h, |x, y| {
            let v = (((x * 13 + y * 7) ^ (x >> 2)) & 0xff) as u8;
            Rgb([v, v, v])
        })
    };

    let jpg_path = scan_lib.join("scan_2000x3000.jpg");
    let png_path = scan_lib.join("scan_2000x3000.png");
    let webp_path = workspace.path().join("sample.webp");
    let gif_path = workspace.path().join("sample.gif");

    let realistic_img = DynamicImage::ImageRgb8(make_rgb(2000, 3000));
    realistic_img
        .save_with_format(&jpg_path, ImageFormat::Jpeg)
        .expect("save jpg");
    realistic_img
        .save_with_format(&png_path, ImageFormat::Png)
        .expect("save png");
    DynamicImage::ImageRgb8(make_rgb(1200, 1800))
        .save_with_format(&webp_path, ImageFormat::WebP)
        .expect("save webp");
    {
        let file = fs::File::create(&gif_path).expect("create gif");
        let mut enc = GifEncoder::new(file);
        let f1 = Frame::from_parts(
            RgbaImage::from_pixel(400, 600, Rgba([220, 40, 80, 255])),
            0,
            0,
            Delay::from_numer_denom_ms(100, 1),
        );
        let f2 = Frame::from_parts(
            RgbaImage::from_pixel(400, 600, Rgba([40, 180, 120, 255])),
            0,
            0,
            Delay::from_numer_denom_ms(100, 1),
        );
        enc.encode_frames(vec![f1, f2]).expect("encode gif");
    }

    let thumb_cases = [
        ("Miniature JPEG 2000x3000", &jpg_path, "jpg", "b_jpg", 500.0),
        ("Miniature PNG 2000x3000", &png_path, "png", "b_png", 800.0),
        (
            "Miniature WebP 1200x1800",
            &webp_path,
            "webp",
            "b_webp",
            400.0,
        ),
        (
            "Miniature GIF animé 400x600",
            &gif_path,
            "gif",
            "b_gif",
            200.0,
        ),
    ];
    for (label, path, ext, id, baseline_ms) in thumb_cases {
        let size = fs::metadata(path).expect("meta").len();
        let t0 = Instant::now();
        let (bytes, mime) = get_or_create_thumbnail_sized(
            &thumbs_dir,
            id,
            path,
            ext,
            size,
            1_000,
            ThumbnailSize::Grid,
        )
        .expect("thumb");
        let ms = t0.elapsed().as_secs_f64() * 1000.0;
        metrics.push(record_metric(
            label,
            ms,
            baseline_ms,
            format!("{:.1} KiB ({mime})", bytes.len() as f64 / 1024.0),
        ));
    }

    // 5. Route /view on 2000x3000 JPEG (direct pass-through) and PNG (downscale)
    let view_catalog = CatalogService::new(
        workspace.path().join("view_data"),
        Box::new(SinglePicker(Some(scan_lib))),
    )
    .expect("view catalog");
    let view_scan = view_catalog
        .add_library_via_dialog()
        .expect("scan")
        .expect("picked");
    let view_imgs = view_catalog
        .list_folder_images(&view_scan.folders[0].id)
        .expect("list");
    let jpg_id = &view_imgs
        .iter()
        .find(|i| i.extension == "jpg")
        .expect("jpg")
        .id;
    let png_id = &view_imgs
        .iter()
        .find(|i| i.extension == "png")
        .expect("png")
        .id;

    let t_vj = Instant::now();
    let r_vj = handle_protocol_request(&view_catalog, &format!("/view/{jpg_id}?w=1920"));
    assert_eq!(r_vj.status, 200);
    metrics.push(record_metric(
        "Route /view JPEG 2000x3000 (direct)",
        t_vj.elapsed().as_secs_f64() * 1000.0,
        50.0,
        format!("{:.1} KiB", r_vj.body.len() as f64 / 1024.0),
    ));

    let t_vp = Instant::now();
    let r_vp = handle_protocol_request(&view_catalog, &format!("/view/{png_id}?w=1920"));
    assert_eq!(r_vp.status, 200);
    metrics.push(record_metric(
        "Route /view PNG 2000x3000 (downscale)",
        t_vp.elapsed().as_secs_f64() * 1000.0,
        1_500.0,
        format!("{:.1} KiB", r_vp.body.len() as f64 / 1024.0),
    ));

    // 6. Cold folder listing & library folders listing (SHI-152)
    let first_chapter_id = deferred
        .list_library_folders(&scan.library.id)
        .expect("list_library_folders")
        .into_iter()
        .find(|f| f.image_count == 100)
        .expect("chapter with 100 images")
        .id;

    let t_folders = Instant::now();
    let listed_folders = deferred
        .list_library_folders(&scan.library.id)
        .expect("list_library_folders bench");
    metrics.push(record_metric(
        "list_library_folders (100 chapitres)",
        t_folders.elapsed().as_secs_f64() * 1000.0,
        50.0,
        format!("{} dossiers", listed_folders.len()),
    ));

    let t_cold_list = Instant::now();
    let (cold_imgs, _needs_enrich) = deferred
        .list_folder_images_snapshot(&first_chapter_id)
        .expect("list_folder_images_snapshot");
    assert_eq!(cold_imgs.len(), 100);
    metrics.push(record_metric(
        "Ouverture dossier froid (snapshot 100 images)",
        t_cold_list.elapsed().as_secs_f64() * 1000.0,
        25.0,
        format!("{} images en mémoire", cold_imgs.len()),
    ));

    // 7. Protocol /thumb cache miss (first thumbnail) vs disk cache hit & throughput (SHI-152)
    let t_first_thumb = Instant::now();
    let r_thumb_miss = handle_protocol_request(&view_catalog, &format!("/thumb/{jpg_id}"));
    assert_eq!(r_thumb_miss.status, 200);
    metrics.push(record_metric(
        "Protocole /thumb première miniature (miss)",
        t_first_thumb.elapsed().as_secs_f64() * 1000.0,
        500.0,
        format!("{:.1} KiB", r_thumb_miss.body.len() as f64 / 1024.0),
    ));

    let t_thumb_hit = Instant::now();
    let r_thumb_hit = handle_protocol_request(&view_catalog, &format!("/thumb/{jpg_id}"));
    assert_eq!(r_thumb_hit.status, 200);
    metrics.push(record_metric(
        "Protocole /thumb cache hit disque",
        t_thumb_hit.elapsed().as_secs_f64() * 1000.0,
        20.0,
        format!("{:.1} KiB", r_thumb_hit.body.len() as f64 / 1024.0),
    ));

    let batch_sample = &cold_imgs[..20];
    let t_batch = Instant::now();
    for img in batch_sample {
        let resp = handle_protocol_request(&deferred, &format!("/thumb/{}", img.id));
        assert_eq!(resp.status, 200);
    }
    let batch_ms = t_batch.elapsed().as_secs_f64() * 1000.0;
    let thumbs_per_sec = if batch_ms > 0.0 {
        (batch_sample.len() as f64) * 1000.0 / batch_ms
    } else {
        0.0
    };
    metrics.push(record_metric(
        "Débit /thumb 20 miniatures (froid)",
        batch_ms,
        1_000.0,
        format!("{thumbs_per_sec:.0} miniatures/s"),
    ));

    // 8. Archives: CBZ (ZIP handle cache) & 7z (solid cache)
    let page_bytes = fs::read(&jpg_path).expect("read jpg");
    let cbz_path = workspace.path().join("bench.cbz");
    {
        let f = fs::File::create(&cbz_path).expect("create cbz");
        let mut w = zip::ZipWriter::new(f);
        for i in 0..5usize {
            w.start_file(format!("p_{i:02}.jpg"), SimpleFileOptions::default())
                .expect("start");
            w.write_all(&page_bytes).expect("write");
        }
        w.finish().expect("finish");
    }
    let t_cbz = Instant::now();
    let cbz_entries = inspect_archive(&cbz_path).expect("inspect cbz");
    for e in &cbz_entries {
        let _ = read_archive_entry_bytes(&cbz_path, e.entry_index).expect("read cbz");
    }
    metrics.push(record_metric(
        "Archive CBZ (inspect + 5 pages)",
        t_cbz.elapsed().as_secs_f64() * 1000.0,
        300.0,
        format!("{} pages", cbz_entries.len()),
    ));

    let sz_path = workspace.path().join("bench.7z");
    {
        let mut w = sevenz_rust2::ArchiveWriter::create(&sz_path).expect("create 7z");
        for i in 0..3usize {
            let mut entry = sevenz_rust2::ArchiveEntry::new_file(&format!("p_{i:02}.png"));
            entry.size = tiny_png.len() as u64;
            w.push_archive_entry(entry, Some(std::io::Cursor::new(tiny_png)))
                .expect("push");
        }
        w.finish().expect("finish 7z");
    }
    let t_7z = Instant::now();
    let sz_entries = inspect_archive(&sz_path).expect("inspect 7z");
    for e in &sz_entries {
        let _ = read_archive_entry_bytes(&sz_path, e.entry_index).expect("read 7z");
    }
    metrics.push(record_metric(
        "Archive 7z (inspect + 3 pages)",
        t_7z.elapsed().as_secs_f64() * 1000.0,
        300.0,
        format!("{} pages", sz_entries.len()),
    ));

    let rows: Vec<String> = metrics
        .iter()
        .map(|m| {
            format!(
                "| {} | {:.1} ms | {:.1} ms | {:+.0}% | {} | {} |",
                m.name, m.duration_ms, m.baseline_ms, m.regression_pct, m.status, m.detail
            )
        })
        .collect();

    let summary = format!(
        "### Shiori Performance Benchmarks (SHI-61)\n\n\
         | Benchmark | Duration | Baseline | Delta | Status | Detail |\n\
         |---|---:|---:|---:|---|---|\n{}\n",
        rows.join("\n")
    );
    println!("{summary}");

    if let Ok(json_path) = std::env::var("SHIORI_BENCH_JSON")
        && let Ok(json) = serde_json::to_string_pretty(&metrics)
    {
        let _ = fs::write(json_path, json);
    }

    if let Ok(summary_path) = std::env::var("GITHUB_STEP_SUMMARY")
        && let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(summary_path)
    {
        let _ = writeln!(file, "{summary}");
    }
}
