import type {
  AuthSession,
  BinaryAsset,
  ConflictCopy,
  DriveFolderRef,
  FileMetadata,
  FolderEntry,
  PendingOperation,
  TextDocument,
} from '@core/models';

export const ROOT_FOLDER_ID = 'root';

export interface ListFolderResult {
  folders: FolderEntry[];
  files: FileMetadata[];
}

export interface LocalFileProvider {
  initialize(): Promise<void>;
  getFolder(folderId: string): Promise<FolderEntry | null>;
  listFolders(parentId: string, includeDeleted?: boolean): Promise<FolderEntry[]>;
  listAllFolders(includeDeleted?: boolean): Promise<FolderEntry[]>;
  saveFolder(folder: FolderEntry): Promise<void>;
  deleteFolderPermanently(folderId: string): Promise<void>;

  getFileMetadata(fileId: string): Promise<FileMetadata | null>;
  listFiles(parentId: string, includeDeleted?: boolean): Promise<FileMetadata[]>;
  listAllFiles(includeDeleted?: boolean): Promise<FileMetadata[]>;
  saveFileMetadata(metadata: FileMetadata): Promise<void>;
  deleteFilePermanently(fileId: string): Promise<void>;

  readTextContent(fileId: string): Promise<string | null>;
  writeTextContent(fileId: string, content: string): Promise<void>;
  readBinaryContent(fileId: string): Promise<Uint8Array | null>;
  writeBinaryContent(fileId: string, data: Uint8Array): Promise<void>;
  evictCachedContent?(fileId: string): Promise<void>;

  listPendingOperations(): Promise<PendingOperation[]>;
  enqueuePendingOperation(op: PendingOperation): Promise<void>;
  removePendingOperation(opId: string): Promise<void>;
  clearPendingForEntity(entityId: string): Promise<void>;

  listConflicts(): Promise<ConflictCopy[]>;
  saveConflict(conflict: ConflictCopy): Promise<void>;
  deleteConflict(conflictId: string): Promise<void>;

  getCacheStats(): Promise<{ fileCount: number; totalBytes: number }>;
  clearAll(): Promise<void>;
}

export interface AuthenticationProvider {
  getSession(): AuthSession;
  getAccessToken(): Promise<string | null>;
  beginLogin(): Promise<AuthSession>;
  handleRedirectCallback(callbackUrl: string): Promise<AuthSession>;
  logout(): Promise<void>;
  revokeAccess(): Promise<void>;
  subscribe(listener: (session: AuthSession) => void): () => void;
}

export interface RemoteFileRecord {
  driveFileId: string;
  name: string;
  mimeType: string;
  driveParentId: string | null;
  revisionId: string | null;
  modifiedTime: string;
  size: number;
  trashed: boolean;
}

export interface RemoteDriveProvider {
  listFolders(parentDriveId: string | null): Promise<DriveFolderRef[]>;
  createFolder(name: string, parentDriveId: string | null): Promise<DriveFolderRef>;
  getFolder(driveFolderId: string): Promise<DriveFolderRef | null>;
  listFilesInFolder(folderDriveId: string): Promise<RemoteFileRecord[]>;
  getFileMetadata(driveFileId: string): Promise<RemoteFileRecord | null>;
  downloadFile(driveFileId: string): Promise<Uint8Array>;
  generateIds?(count?: number): Promise<string[]>;
  createFile(params: {
    id?: string;
    name: string;
    mimeType: string;
    parentDriveId: string;
    content: Uint8Array;
  }): Promise<RemoteFileRecord>;
  updateFile(params: {
    driveFileId: string;
    name?: string;
    mimeType?: string;
    content?: Uint8Array;
    addParentId?: string;
    removeParentId?: string;
  }): Promise<RemoteFileRecord>;
  deleteFile(driveFileId: string): Promise<void>;
}

export interface StorageProvider {
  initialize(): Promise<void>;
  listFolder(parentId?: string): Promise<ListFolderResult>;
  listAllFolders(): Promise<FolderEntry[]>;
  listAllFiles(): Promise<FileMetadata[]>;
  createFolder(name: string, parentId?: string): Promise<FolderEntry>;
  renameFolder(folderId: string, newName: string): Promise<FolderEntry>;
  deleteFolder(folderId: string): Promise<void>;

  createTextDocument(params: {
    name: string;
    kind: 'markdown' | 'text';
    parentId?: string;
    content?: string;
  }): Promise<TextDocument>;
  readTextDocument(fileId: string): Promise<TextDocument>;
  updateTextDocument(fileId: string, content: string): Promise<TextDocument>;

  saveBinaryAsset(params: {
    name: string;
    mimeType?: string;
    parentId?: string;
    data: Uint8Array;
  }): Promise<BinaryAsset>;
  readBinaryAsset(fileId: string): Promise<BinaryAsset>;

  renameFile(fileId: string, newName: string): Promise<FileMetadata>;
  moveFile(fileId: string, newParentId: string): Promise<FileMetadata>;
  deleteFile(fileId: string): Promise<void>;
  setOfflinePinned(fileId: string, pinned: boolean): Promise<FileMetadata>;
}

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  deleted: number;
  conflicts: number;
  errors: number;
}

export interface SyncProvider {
  syncNow(): Promise<SyncReport>;
  isOnline(): boolean;
}
