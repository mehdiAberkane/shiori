fn main() {
    let app_manifest = tauri_build::AppManifest::new().commands(&[
        "get_app_info",
        "list_libraries",
        "add_library",
        "remove_library",
        "rescan_library",
        "list_library_folders",
        "list_folder_images",
        "search_global_images",
        "list_reading_progress",
        "update_reading_progress",
        "set_folder_read_status",
        "list_favorite_folders",
        "set_folder_favorite",
        "rename_folder",
        "trash_folder",
        "copy_or_move_folder",
        "export_folder_via_dialog",
        "get_quick_copy_destination",
        "pick_quick_copy_destination",
        "clear_quick_copy_destination",
        "quick_copy_folder",
        "quick_copy_image",
        "check_for_update",
        "install_latest_update",
        "get_app_settings",
        "update_app_settings",
        "reset_app_settings",
        "get_thumbnail_cache_stats",
        "clear_thumbnail_cache",
        "set_window_fullscreen",
    ]);

    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app_manifest))
        .expect("failed to run tauri-build");
}
