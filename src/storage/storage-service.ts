import {
  ensureExtension,
  resolveFileTypeInfo,
  utf8ByteLength,
  validateEntryName,
} from '@core/filenames';
import type {
  BinaryAsset,
  FileMetadata,
  FolderEntry,
  PendingOpType,
  TextDocument,
} from '@core/models';
import {
  ListFolderResult,
  LocalFileProvider,
  ROOT_FOLDER_ID,
  StorageProvider,
} from './providers';

export class StorageNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageNotFoundError';
  }
}

export class DuplicateEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateEntryError';
  }
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class LocalFirstStorageService implements StorageProvider {
  constructor(private readonly local: LocalFileProvider) {}

  getLocalProvider(): LocalFileProvider {
    return this.local;
  }

  async initialize(): Promise<void> {
    await this.local.initialize();
    const root = await this.local.getFolder(ROOT_FOLDER_ID);
    if (!root) {
      await this.local.saveFolder({
        id: ROOT_FOLDER_ID,
        driveFolderId: null,
        name: 'MyNotes',
        parentId: null,
        driveParentId: null,
        localModifiedTime: nowIso(),
        remoteModifiedTime: null,
        syncStatus: 'SYNCED',
        deleted: false,
        offlinePinned: false,
      });
    }
  }

  private async ensureParentExists(parentId: string): Promise<FolderEntry> {
    const parent = await this.local.getFolder(parentId);
    if (!parent || parent.deleted) {
      throw new StorageNotFoundError(`Parent folder "${parentId}" does not exist.`);
    }
    return parent;
  }

  private async assertUniqueNameInFolder(
    parentId: string,
    name: string,
    ignoreId?: string,
  ): Promise<void> {
    const targetLower = name.toLowerCase();
    const [folders, files] = await Promise.all([
      this.local.listFolders(parentId, false),
      this.local.listFiles(parentId, false),
    ]);
    const folderConflict = folders.some(
      (f) => f.id !== ignoreId && f.name.toLowerCase() === targetLower,
    );
    const fileConflict = files.some(
      (f) => f.id !== ignoreId && f.name.toLowerCase() === targetLower,
    );
    if (folderConflict || fileConflict) {
      throw new DuplicateEntryError(`An item named "${name}" already exists in this folder.`);
    }
  }

  private async queueOp(
    entityType: 'file' | 'folder',
    entityId: string,
    opType: PendingOpType,
  ): Promise<void> {
    // Coalesce pending operations per entity so repeated autosaves don't inflate the queue.
    await this.local.clearPendingForEntity(entityId);
    await this.local.enqueuePendingOperation({
      id: generateId(),
      entityType,
      entityId,
      opType,
      createdAt: nowIso(),
      attempts: 0,
      lastError: null,
      nextRetryAt: null,
    });
  }

  async listFolder(parentId = ROOT_FOLDER_ID): Promise<ListFolderResult> {
    await this.ensureParentExists(parentId);
    const [folders, files] = await Promise.all([
      this.local.listFolders(parentId, false),
      this.local.listFiles(parentId, false),
    ]);
    return { folders, files };
  }

  async listAllFolders(): Promise<FolderEntry[]> {
    return this.local.listAllFolders(false);
  }

  async listAllFiles(): Promise<FileMetadata[]> {
    return this.local.listAllFiles(false);
  }

  async createFolder(name: string, parentId = ROOT_FOLDER_ID): Promise<FolderEntry> {
    const validated = validateEntryName(name);
    const parent = await this.ensureParentExists(parentId);
    await this.assertUniqueNameInFolder(parentId, validated);

    const folder: FolderEntry = {
      id: generateId(),
      driveFolderId: null,
      name: validated,
      parentId,
      driveParentId: parent.driveFolderId,
      localModifiedTime: nowIso(),
      remoteModifiedTime: null,
      syncStatus: 'PENDING_UPLOAD',
      deleted: false,
      offlinePinned: parent.offlinePinned,
    };

    await this.local.saveFolder(folder);
    await this.queueOp('folder', folder.id, 'CREATE');
    return folder;
  }

  async renameFolder(folderId: string, newName: string): Promise<FolderEntry> {
    if (folderId === ROOT_FOLDER_ID) {
      throw new Error('Root folder cannot be renamed directly.');
    }
    const existing = await this.local.getFolder(folderId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`Folder "${folderId}" not found.`);
    }
    const validated = validateEntryName(newName);
    const parentId = existing.parentId ?? ROOT_FOLDER_ID;
    await this.assertUniqueNameInFolder(parentId, validated, folderId);

    const updated: FolderEntry = {
      ...existing,
      name: validated,
      localModifiedTime: nowIso(),
      syncStatus: 'PENDING_UPLOAD',
    };
    await this.local.saveFolder(updated);
    await this.queueOp('folder', folderId, 'RENAME');
    return updated;
  }

  async deleteFolder(folderId: string): Promise<void> {
    if (folderId === ROOT_FOLDER_ID) {
      throw new Error('Root folder cannot be deleted.');
    }
    const existing = await this.local.getFolder(folderId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`Folder "${folderId}" not found.`);
    }

    const [childFolders, childFiles] = await Promise.all([
      this.local.listFolders(folderId, false),
      this.local.listFiles(folderId, false),
    ]);
    for (const child of childFiles) {
      await this.deleteFile(child.id);
    }
    for (const sub of childFolders) {
      await this.deleteFolder(sub.id);
    }

    if (!existing.driveFolderId) {
      await this.local.clearPendingForEntity(folderId);
      await this.local.deleteFolderPermanently(folderId);
      return;
    }

    await this.local.saveFolder({
      ...existing,
      deleted: true,
      localModifiedTime: nowIso(),
      syncStatus: 'PENDING_UPLOAD',
    });
    await this.queueOp('folder', folderId, 'DELETE');
  }

  async createTextDocument(params: {
    name: string;
    kind: 'markdown' | 'text';
    parentId?: string;
    content?: string;
  }): Promise<TextDocument> {
    const parentId = params.parentId ?? ROOT_FOLDER_ID;
    const parent = await this.ensureParentExists(parentId);
    const filename = ensureExtension(params.name, params.kind);
    await this.assertUniqueNameInFolder(parentId, filename);

    const { kind, mimeType } = resolveFileTypeInfo(filename);
    const content = params.content ?? '';
    const metadata: FileMetadata = {
      id: generateId(),
      driveFileId: null,
      name: filename,
      kind,
      mimeType,
      parentId,
      driveParentId: parent.driveFolderId,
      driveRevisionId: null,
      remoteModifiedTime: null,
      localModifiedTime: nowIso(),
      size: utf8ByteLength(content),
      syncStatus: 'PENDING_UPLOAD',
      deleted: false,
      offlinePinned: parent.offlinePinned,
      cachedLocally: true,
    };

    // Local write must complete before save returns (Section 4.2).
    await this.local.writeTextContent(metadata.id, content);
    await this.local.saveFileMetadata(metadata);
    await this.queueOp('file', metadata.id, 'CREATE');

    return { metadata, content };
  }

  async readTextDocument(fileId: string): Promise<TextDocument> {
    const metadata = await this.local.getFileMetadata(fileId);
    if (!metadata || metadata.deleted) {
      throw new StorageNotFoundError(`Document "${fileId}" not found.`);
    }
    if (metadata.kind === 'image') {
      throw new Error(`File "${metadata.name}" is an image, not a text document.`);
    }
    const content = await this.local.readTextContent(fileId);
    if (content === null) {
      throw new StorageNotFoundError(`Document "${metadata.name}" is not cached locally.`);
    }
    return { metadata, content };
  }

  async updateTextDocument(fileId: string, content: string): Promise<TextDocument> {
    const existing = await this.local.getFileMetadata(fileId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`Document "${fileId}" not found.`);
    }
    if (existing.kind === 'image') {
      throw new Error(`File "${existing.name}" is an image, not a text document.`);
    }

    const updated: FileMetadata = {
      ...existing,
      localModifiedTime: nowIso(),
      size: utf8ByteLength(content),
      syncStatus: 'PENDING_UPLOAD',
      cachedLocally: true,
    };

    await this.local.writeTextContent(fileId, content);
    await this.local.saveFileMetadata(updated);
    await this.queueOp('file', fileId, existing.driveFileId ? 'UPDATE' : 'CREATE');

    return { metadata: updated, content };
  }

  async saveBinaryAsset(params: {
    name: string;
    mimeType?: string;
    parentId?: string;
    data: Uint8Array;
  }): Promise<BinaryAsset> {
    const parentId = params.parentId ?? ROOT_FOLDER_ID;
    const parent = await this.ensureParentExists(parentId);
    const filename = validateEntryName(params.name);
    const { kind, mimeType } = resolveFileTypeInfo(filename, params.mimeType);
    if (kind !== 'image') {
      throw new Error(`Expected an image file for binary upload, got "${filename}".`);
    }
    await this.assertUniqueNameInFolder(parentId, filename);

    const copy = new Uint8Array(params.data);
    const metadata: FileMetadata = {
      id: generateId(),
      driveFileId: null,
      name: filename,
      kind,
      mimeType,
      parentId,
      driveParentId: parent.driveFolderId,
      driveRevisionId: null,
      remoteModifiedTime: null,
      localModifiedTime: nowIso(),
      size: copy.byteLength,
      syncStatus: 'PENDING_UPLOAD',
      deleted: false,
      offlinePinned: parent.offlinePinned,
      cachedLocally: true,
    };

    await this.local.writeBinaryContent(metadata.id, copy);
    await this.local.saveFileMetadata(metadata);
    await this.queueOp('file', metadata.id, 'CREATE');

    return { metadata, data: copy };
  }

  async readBinaryAsset(fileId: string): Promise<BinaryAsset> {
    const metadata = await this.local.getFileMetadata(fileId);
    if (!metadata || metadata.deleted) {
      throw new StorageNotFoundError(`Asset "${fileId}" not found.`);
    }
    const data = await this.local.readBinaryContent(fileId);
    if (!data) {
      throw new StorageNotFoundError(`Asset "${metadata.name}" is not cached locally.`);
    }
    return { metadata, data };
  }

  async renameFile(fileId: string, newName: string): Promise<FileMetadata> {
    const existing = await this.local.getFileMetadata(fileId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`File "${fileId}" not found.`);
    }

    const validated =
      existing.kind === 'image'
        ? validateEntryName(newName)
        : ensureExtension(newName, existing.kind);

    if (existing.kind === 'image') {
      resolveFileTypeInfo(validated, existing.mimeType);
    }

    await this.assertUniqueNameInFolder(existing.parentId, validated, fileId);

    const updated: FileMetadata = {
      ...existing,
      name: validated,
      localModifiedTime: nowIso(),
      syncStatus: 'PENDING_UPLOAD',
    };
    await this.local.saveFileMetadata(updated);
    await this.queueOp('file', fileId, existing.driveFileId ? 'RENAME' : 'CREATE');
    return updated;
  }

  async moveFile(fileId: string, newParentId: string): Promise<FileMetadata> {
    const existing = await this.local.getFileMetadata(fileId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`File "${fileId}" not found.`);
    }
    await this.ensureParentExists(newParentId);
    await this.assertUniqueNameInFolder(newParentId, existing.name, fileId);

    const updated: FileMetadata = {
      ...existing,
      parentId: newParentId,
      localModifiedTime: nowIso(),
      syncStatus: 'PENDING_UPLOAD',
    };
    await this.local.saveFileMetadata(updated);
    await this.queueOp('file', fileId, existing.driveFileId ? 'MOVE' : 'CREATE');
    return updated;
  }

  async deleteFile(fileId: string): Promise<void> {
    const existing = await this.local.getFileMetadata(fileId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`File "${fileId}" not found.`);
    }

    if (!existing.driveFileId) {
      await this.local.clearPendingForEntity(fileId);
      await this.local.deleteFilePermanently(fileId);
      return;
    }

    await this.local.saveFileMetadata({
      ...existing,
      deleted: true,
      localModifiedTime: nowIso(),
      syncStatus: 'PENDING_UPLOAD',
    });
    await this.queueOp('file', fileId, 'DELETE');
  }

  async setOfflinePinned(fileId: string, pinned: boolean): Promise<FileMetadata> {
    const existing = await this.local.getFileMetadata(fileId);
    if (!existing || existing.deleted) {
      throw new StorageNotFoundError(`File "${fileId}" not found.`);
    }
    const updated: FileMetadata = {
      ...existing,
      offlinePinned: pinned,
    };
    await this.local.saveFileMetadata(updated);
    return updated;
  }
}
