import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  mockAddLibrary,
  mockGetAppInfo,
  mockListFolderImages,
  mockListLibraries,
  mockListLibraryFolders,
  mockRemoveLibrary,
  mockRescanLibrary,
  mockSvgCoverDataUri,
} from "../dev/mockBackend";
import type {
  AppInfo,
  FolderEntry,
  ImageEntry,
  LibraryScanSummary,
  LibrarySummary,
} from "../types/catalog";

export type {
  AppInfo,
  FolderEntry,
  ImageEntry,
  LibraryScanSummary,
  LibrarySummary,
};

const SHIORI_PROTOCOL_ORIGIN = "http://shiori.localhost";

export function buildShioriAssetUrl(kind: "image" | "thumb", imageId: string): string {
  return `${SHIORI_PROTOCOL_ORIGIN}/${kind}/${encodeURIComponent(imageId)}`;
}

export function getThumbnailUrl(imageId: string): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("thumb", imageId);
}

export function getImageUrl(imageId: string): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("image", imageId);
}

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauri()) {
    return mockGetAppInfo();
  }
  return invoke<AppInfo>("get_app_info");
}

export async function listLibraries(): Promise<LibrarySummary[]> {
  if (!isTauri()) {
    return mockListLibraries();
  }
  return invoke<LibrarySummary[]>("list_libraries");
}

export async function addLibrary(): Promise<LibraryScanSummary | null> {
  if (!isTauri()) {
    return mockAddLibrary();
  }
  return invoke<LibraryScanSummary | null>("add_library");
}

export async function removeLibrary(libraryId: string): Promise<LibrarySummary[]> {
  if (!isTauri()) {
    return mockRemoveLibrary(libraryId);
  }
  return invoke<LibrarySummary[]>("remove_library", { libraryId });
}

export async function rescanLibrary(libraryId: string): Promise<LibraryScanSummary> {
  if (!isTauri()) {
    return mockRescanLibrary(libraryId);
  }
  return invoke<LibraryScanSummary>("rescan_library", { libraryId });
}

export async function listLibraryFolders(libraryId: string): Promise<FolderEntry[]> {
  if (!isTauri()) {
    return mockListLibraryFolders(libraryId);
  }
  return invoke<FolderEntry[]>("list_library_folders", { libraryId });
}

export async function listFolderImages(folderId: string): Promise<ImageEntry[]> {
  if (!isTauri()) {
    return mockListFolderImages(folderId);
  }
  return invoke<ImageEntry[]>("list_folder_images", { folderId });
}
