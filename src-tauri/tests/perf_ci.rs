use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::Instant;

use image::{
    Delay, DynamicImage, Frame, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage,
    codecs::gif::GifEncoder,
};
use rayon::prelude::*;
use shiori_lib::catalog::{CatalogService, FolderPicker};
use shiori_lib::thumbnails::{ThumbnailSize, get_or_create_thumbnail_sized};
use tempfile::tempdir;

struct SinglePicker(Option<PathBuf>);
impl FolderPicker for SinglePicker {
    fn pick_folder(&self) -> Option<PathBuf> {
        self.0.clone()
    }
}

#[test]
#[ignore = "CI indicative performance benchmark (SHI-27)"]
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

    // 1. Scan benchmark: 100 chapters * 100 images = 10,000 files
    (0..100usize).into_par_iter().for_each(|d| {
        let dir = lib_root.join(format!("Chapter_{d:03}"));
        fs::create_dir_all(&dir).expect("mkdir");
        for f in 0..100usize {
            fs::write(dir.join(format!("{f:03}.png")), tiny_png).expect("write png");
        }
    });

    let catalog =
        CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_root)))).expect("init");
    let t_scan = Instant::now();
    let scan = catalog
        .add_library_via_dialog()
        .expect("scan")
        .expect("picked");
    let scan_ms = t_scan.elapsed().as_millis();
    assert_eq!(scan.library.image_count, 10_000);

    // 2. Thumbnail generation benchmarks (JPEG, PNG, WebP, GIF)
    let thumbs_dir = workspace.path().join("thumbs_bench");
    let make_rgb = |w: u32, h: u32| -> RgbImage {
        RgbImage::from_fn(w, h, |x, y| {
            Rgb([
                ((x * 255) / w) as u8,
                ((y * 255) / h) as u8,
                (((x + y) * 127) / (w + h)) as u8,
            ])
        })
    };

    let jpg_path = workspace.path().join("sample.jpg");
    let png_path = workspace.path().join("sample.png");
    let webp_path = workspace.path().join("sample.webp");
    let gif_path = workspace.path().join("sample.gif");

    DynamicImage::ImageRgb8(make_rgb(1200, 1800))
        .save_with_format(&jpg_path, ImageFormat::Jpeg)
        .expect("save jpg");
    DynamicImage::ImageRgb8(make_rgb(1200, 1800))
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

    let cases = [
        ("JPEG (1200x1800)", &jpg_path, "jpg", "bench_jpg"),
        ("PNG (1200x1800)", &png_path, "png", "bench_png"),
        ("WebP (1200x1800)", &webp_path, "webp", "bench_webp"),
        ("GIF animé (400x600)", &gif_path, "gif", "bench_gif"),
    ];

    let mut rows = Vec::new();
    for (label, path, ext, id) in cases {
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
        rows.push(format!(
            "| {label} | {ms:.1} ms | {:.1} KiB ({mime}) |",
            bytes.len() as f64 / 1024.0
        ));
    }

    let summary = format!(
        "### Shiori Performance Benchmarks (Indicative)\n\n\
         | Benchmark | Duration | Output |\n\
         |---|---:|---:|\n\
         | Scan 10,000 files (100 chapters) | {scan_ms} ms | 10,000 images |\n{}\n",
        rows.join("\n")
    );
    println!("{summary}");

    if let Ok(summary_path) = std::env::var("GITHUB_STEP_SUMMARY")
        && let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(summary_path)
    {
        let _ = writeln!(file, "{summary}");
    }
}
