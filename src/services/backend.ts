import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  mockAddLibrary,
  mockGetAppInfo,
  mockListFolderImages,
  mockListLibraries,
  mockListLibraryFolders,
  mockListReadingProgress,
  mockRemoveLibrary,
  mockRescanLibrary,
  mockSetFolderReadStatus,
  mockSvgCoverDataUri,
  mockUpdateReadingProgress,
  subscribeMockScanEvents,
} from "../dev/mockBackend";
import type {
  AppInfo,
  FolderEntry,
  ImageEntry,
  LibraryScanSummary,
  LibrarySummary,
  ReadingProgress,
  ReadingStatus,
  ScanDoneEvent,
  ScanProgressEvent,
} from "../types/catalog";

export type {
  AppInfo,
  FolderEntry,
  ImageEntry,
  LibraryScanSummary,
  LibrarySummary,
  ReadingProgress,
  ReadingStatus,
  ScanDoneEvent,
  ScanProgressEvent,
};

const SHIORI_PROTOCOL_ORIGIN = "http://shiori.localhost";

export type ThumbnailSize = "grid" | "compact";

export interface AssetVersion {
  modifiedMs: number;
  sizeBytes: number;
}

export function buildShioriAssetUrl(
  kind: "image" | "thumb",
  imageId: string,
  size: ThumbnailSize = "grid",
  version?: AssetVersion,
): string {
  const base =
    kind === "thumb" && size === "compact"
      ? `${SHIORI_PROTOCOL_ORIGIN}/thumb/compact/${encodeURIComponent(imageId)}`
      : `${SHIORI_PROTOCOL_ORIGIN}/${kind}/${encodeURIComponent(imageId)}`;
  if (!version) {
    return base;
  }
  return `${base}?v=${encodeURIComponent(`${version.modifiedMs}-${version.sizeBytes}`)}`;
}

export function getThumbnailUrl(
  imageId: string,
  size: ThumbnailSize = "grid",
  version?: AssetVersion,
): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("thumb", imageId, size, version);
}

export function getImageUrl(imageId: string, version?: AssetVersion): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("image", imageId, "grid", version);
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

export async function listReadingProgress(): Promise<Record<string, ReadingProgress>> {
  if (!isTauri()) {
    return mockListReadingProgress();
  }
  return invoke<Record<string, ReadingProgress>>("list_reading_progress");
}

export async function updateReadingProgress(
  folderId: string,
  pageIndex: number,
  totalPages: number,
): Promise<ReadingProgress> {
  if (!isTauri()) {
    return mockUpdateReadingProgress(folderId, pageIndex, totalPages);
  }
  return invoke<ReadingProgress>("update_reading_progress", {
    folderId,
    pageIndex,
    totalPages,
  });
}

export async function setFolderReadStatus(
  folderId: string,
  totalPages: number,
  read: boolean,
): Promise<ReadingProgress | null> {
  if (!isTauri()) {
    return mockSetFolderReadStatus(folderId, totalPages, read);
  }
  return invoke<ReadingProgress | null>("set_folder_read_status", {
    folderId,
    totalPages,
    read,
  });
}

export async function subscribeScanEvents(handlers: {
  onProgress?: (event: ScanProgressEvent) => void;
  onDone?: (event: ScanDoneEvent) => void;
}): Promise<() => void> {
  if (!isTauri()) {
    return subscribeMockScanEvents(handlers);
  }

  const unlisteners: Array<() => void> = [];
  if (handlers.onProgress) {
    const onProgress = handlers.onProgress;
    unlisteners.push(
      await listen<ScanProgressEvent>("scan-progress", (event) => {
        onProgress(event.payload);
      }),
    );
  }
  if (handlers.onDone) {
    const onDone = handlers.onDone;
    unlisteners.push(
      await listen<ScanDoneEvent>("scan-done", (event) => {
        onDone(event.payload);
      }),
    );
  }

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}
