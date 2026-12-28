export type SyncStatus =
  | 'SYNCED'
  | 'PENDING_UPLOAD'
  | 'PENDING_DOWNLOAD'
  | 'UPLOADING'
  | 'DOWNLOADING'
  | 'CONFLICT'
  | 'ERROR';

export type FileKind = 'markdown' | 'text' | 'image';

export type OfflineStrategy = 'on-demand' | 'selective' | 'full-folder';

export const SUPPORTED_TEXT_MIME_TYPES = {
  md: 'text/markdown',
  txt: 'text/plain',
} as const;

export const SUPPORTED_IMAGE_MIME_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
} as const;

export type SupportedImageMimeType =
  (typeof SUPPORTED_IMAGE_MIME_TYPES)[keyof typeof SUPPORTED_IMAGE_MIME_TYPES];

export interface FileMetadata {
  id: string;
  driveFileId: string | null;
  name: string;
  kind: FileKind;
  mimeType: string;
  parentId: string;
  driveParentId: string | null;
  driveRevisionId: string | null;
  remoteModifiedTime: string | null;
  localModifiedTime: string;
  size: number;
  syncStatus: SyncStatus;
  deleted: boolean;
  offlinePinned: boolean;
  cachedLocally: boolean;
}

export interface FolderEntry {
  id: string;
  driveFolderId: string | null;
  name: string;
  parentId: string | null;
  driveParentId: string | null;
  localModifiedTime: string;
  remoteModifiedTime: string | null;
  syncStatus: SyncStatus;
  deleted: boolean;
  offlinePinned: boolean;
}

export interface TextDocument {
  metadata: FileMetadata;
  content: string;
}

export interface BinaryAsset {
  metadata: FileMetadata;
  data: Uint8Array;
}

export interface ConflictCopy {
  id: string;
  fileId: string;
  fileName: string;
  mimeType: string;
  localContent: string | Uint8Array;
  remoteContent: string | Uint8Array;
  localModifiedTime: string;
  remoteModifiedTime: string;
  detectedAt: string;
  remoteRevisionId: string | null;
  remoteDeleted?: boolean;
}

export type PendingOpType = 'CREATE' | 'UPDATE' | 'RENAME' | 'MOVE' | 'DELETE';

export interface PendingOperation {
  id: string;
  entityType: 'file' | 'folder';
  entityId: string;
  opType: PendingOpType;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string | null;
}

export interface AuthSession {
  authenticated: boolean;
  provider: 'google';
  email: string | null;
  displayName: string | null;
  expiresAt: number | null;
}

export interface DriveFolderRef {
  id: string;
  name: string;
  parentId: string | null;
  modifiedTime: string | null;
}
