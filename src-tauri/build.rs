fn main() {
    let app_manifest = tauri_build::AppManifest::new().commands(&["get_app_info"]);

    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app_manifest))
        .expect("failed to run tauri-build");
}
