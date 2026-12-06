export interface AppInfo {
  name: string;
  version: string;
  supportedFormats: string[];
}

export interface LibrarySummary {
  id: string;
  name: string;
  rootDisplay: string;
  available: boolean;
  folderCount: number;
  imageCount: number;
  addedAtMs: number;
}

export interface FolderEntry {
  id: string;
  libraryId: string;
  parentId: string | null;
  name: string;
  relativePath: string;
  imageCount: number;
  subfolderCount: number;
  totalImageCount: number;
  coverImageId: string | null;
}

export interface ImageEntry {
  id: string;
  folderId: string;
  libraryId: string;
  name: string;
  extension: string;
  sizeBytes: number;
  modifiedMs: number;
  isAnimatedGif: boolean;
  width: number | null;
  height: number | null;
}

export interface LibraryScanSummary {
  library: LibrarySummary;
  folders: FolderEntry[];
  scanDurationMs: number;
  thumbnailsWarmed: number;
}
