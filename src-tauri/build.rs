fn main() {
    let app_manifest = tauri_build::AppManifest::new().commands(&[
        "get_app_info",
        "list_libraries",
        "add_library",
        "remove_library",
        "rescan_library",
        "list_library_folders",
        "list_folder_images",
        "list_reading_progress",
        "update_reading_progress",
        "set_folder_read_status",
    ]);

    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app_manifest))
        .expect("failed to run tauri-build");
}
