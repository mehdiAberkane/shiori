import { invoke, isTauri } from "@tauri-apps/api/core";

export interface AppInfo {
  name: string;
  version: string;
  supportedFormats: string[];
}

const MOCK_APP_INFO: AppInfo = {
  name: "Shiori",
  version: "0.1.0",
  supportedFormats: ["png", "jpg", "jpeg", "webp", "avif", "gif"],
};

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauri()) {
    return MOCK_APP_INFO;
  }
  return invoke<AppInfo>("get_app_info");
}
