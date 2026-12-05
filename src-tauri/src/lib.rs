use serde::Serialize;

const SUPPORTED_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "avif", "gif"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub supported_formats: Vec<&'static str>,
}

#[must_use]
pub fn build_app_info() -> AppInfo {
    AppInfo {
        name: "Shiori",
        version: env!("CARGO_PKG_VERSION"),
        supported_formats: SUPPORTED_IMAGE_EXTENSIONS.to_vec(),
    }
}

#[tauri::command]
fn get_app_info() -> AppInfo {
    build_app_info()
}

/// Starts the Tauri application runtime.
///
/// # Panics
///
/// Panics if the Tauri context or window runtime fails to initialize.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let _ = serde_json::Value::Null;
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![get_app_info])
        .run(context)
        .expect("error while running Shiori Tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_exposes_expected_metadata_and_formats() {
        let info = build_app_info();
        assert_eq!(info.name, "Shiori");
        assert_eq!(info.version, "0.1.0");
        assert!(info.supported_formats.contains(&"png"));
        assert!(info.supported_formats.contains(&"jpg"));
        assert!(info.supported_formats.contains(&"gif"));
        assert!(info.supported_formats.contains(&"webp"));
    }
}
