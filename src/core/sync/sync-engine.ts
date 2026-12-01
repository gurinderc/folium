import { resolveFileTypeInfo } from '@core/filenames';
import type {
  ConflictCopy,
  FileMetadata,
  FolderEntry,
  PendingOperation,
} from '@core/models';
import {
  LocalFileProvider,
  ROOT_FOLDER_ID,
  RemoteDriveProvider,
  RemoteFileRecord,
  SyncProvider,
  SyncReport,
} from '@storage/providers';

const FOLDER_MIME = 'application/vnd.google-apps.folder';

export function computeBackoffMs(attempts: number, baseMs = 1000, maxMs = 60_000): number {
  const safeAttempt = Math.max(0, attempts);
  return Math.min(maxMs, baseMs * 2 ** safeAttempt);
}

export type ConflictResolutionChoice = 'keep-local' | 'keep-remote' | 'keep-both';

export interface SyncEngineOptions {
  local: LocalFileProvider;
  drive: RemoteDriveProvider;
  getRootDriveFolderId: () => string | null;
  isOnlineFn?: () => boolean;
  nowFn?: () => Date;
}

export class SyncEngine implements SyncProvider {
  private activeSync: Promise<SyncReport> | null = null;
  private readonly isOnlineFn: () => boolean;
  private readonly nowFn: () => Date;

  constructor(private readonly options: SyncEngineOptions) {
    this.isOnlineFn =
      options.isOnlineFn ??
      (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  isOnline(): boolean {
    return this.isOnlineFn();
  }

  async syncNow(): Promise<SyncReport> {
    if (this.activeSync) {
      return this.activeSync;
    }
    this.activeSync = this.runSyncPass().finally(() => {
      this.activeSync = null;
    });
    return this.activeSync;
  }

  private async runSyncPass(): Promise<SyncReport> {
    const report: SyncReport = {
      uploaded: 0,
      downloaded: 0,
      deleted: 0,
      conflicts: 0,
      errors: 0,
    };

    const rootDriveId = this.options.getRootDriveFolderId();
    if (!this.isOnline() || !rootDriveId) {
      return report;
    }

    // Bind local ROOT_FOLDER_ID to the chosen Drive root folder ID.
    const localRoot = await this.options.local.getFolder(ROOT_FOLDER_ID);
    if (localRoot && localRoot.driveFolderId !== rootDriveId) {
      await this.options.local.saveFolder({
        ...localRoot,
        driveFolderId: rootDriveId,
        syncStatus: 'SYNCED',
      });
    }

    // 1. Push pending local operations (deduplicated per entity).
    await this.pushPendingOperations(report);

    // 2. Pull remote tree changes.
    await this.pullRemoteFolder(ROOT_FOLDER_ID, rootDriveId, report);

    return report;
  }

  private async pushPendingOperations(report: SyncReport): Promise<void> {
    const pending = await this.options.local.listPendingOperations();
    const now = this.nowFn();

    // Group ops by entityId to coalesce redundant updates while preserving order.
    const seenEntities = new Set<string>();
    const orderedEntities: PendingOperation[] = [];
    for (const op of pending) {
      if (op.nextRetryAt && new Date(op.nextRetryAt).getTime() > now.getTime()) {
        continue;
      }
      if (!seenEntities.has(op.entityId)) {
        seenEntities.add(op.entityId);
        orderedEntities.push(op);
      }
    }

    // Push folders before files so new parent folders have driveFolderId ready.
    const folderOps = orderedEntities.filter((o) => o.entityType === 'folder');
    const fileOps = orderedEntities.filter((o) => o.entityType === 'file');

    for (const op of [...folderOps, ...fileOps]) {
      try {
        if (op.entityType === 'folder') {
          await this.syncFolderEntity(op.entityId, report);
        } else {
          await this.syncFileEntity(op.entityId, report);
        }
        await this.options.local.clearPendingForEntity(op.entityId);
      } catch (err) {
        report.errors += 1;
        const message = err instanceof Error ? err.message : 'Sync operation failed';
        const nextAttempts = op.attempts + 1;
        const nextRetryAt = new Date(
          now.getTime() + computeBackoffMs(nextAttempts),
        ).toISOString();

        // Update retry metadata on all pending ops for this entity.
        for (const candidate of pending) {
          if (candidate.entityId === op.entityId) {
            await this.options.local.enqueuePendingOperation({
              ...candidate,
              attempts: nextAttempts,
              lastError: message,
              nextRetryAt,
            });
          }
        }

        if (op.entityType === 'file') {
          const meta = await this.options.local.getFileMetadata(op.entityId);
          if (meta && meta.syncStatus !== 'CONFLICT') {
            await this.options.local.saveFileMetadata({ ...meta, syncStatus: 'ERROR' });
          }
        }
      }
    }
  }

  private async ensureParentDriveId(localParentId: string): Promise<string> {
    const parent = await this.options.local.getFolder(localParentId);
    if (!parent) {
      const rootId = this.options.getRootDriveFolderId();
      if (!rootId) throw new Error('No Drive root folder selected.');
      return rootId;
    }
    if (parent.driveFolderId) {
      return parent.driveFolderId;
    }
    const grandParentDriveId = parent.parentId
      ? await this.ensureParentDriveId(parent.parentId)
      : this.options.getRootDriveFolderId();
    const created = await this.options.drive.createFolder(parent.name, grandParentDriveId);
    await this.options.local.saveFolder({
      ...parent,
      driveFolderId: created.id,
      driveParentId: grandParentDriveId,
      syncStatus: 'SYNCED',
    });
    return created.id;
  }

  private async syncFolderEntity(folderId: string, report: SyncReport): Promise<void> {
    const folder = await this.options.local.getFolder(folderId);
    if (!folder) return;

    if (folder.deleted) {
      if (folder.driveFolderId) {
        await this.options.drive.deleteFile(folder.driveFolderId);
        report.deleted += 1;
      }
      await this.options.local.deleteFolderPermanently(folder.id);
      return;
    }

    const parentDriveId = folder.parentId
      ? await this.ensureParentDriveId(folder.parentId)
      : this.options.getRootDriveFolderId();

    if (!folder.driveFolderId) {
      const created = await this.options.drive.createFolder(folder.name, parentDriveId);
      await this.options.local.saveFolder({
        ...folder,
        driveFolderId: created.id,
        driveParentId: parentDriveId,
        remoteModifiedTime: created.modifiedTime,
        syncStatus: 'SYNCED',
      });
      report.uploaded += 1;
      return;
    }

    const updated = await this.options.drive.updateFile({
      driveFileId: folder.driveFolderId,
      name: folder.name,
    });
    await this.options.local.saveFolder({
      ...folder,
      remoteModifiedTime: updated.modifiedTime,
      syncStatus: 'SYNCED',
    });
    report.uploaded += 1;
  }

  private async syncFileEntity(fileId: string, report: SyncReport): Promise<void> {
    const file = await this.options.local.getFileMetadata(fileId);
    if (!file) return;

    if (file.deleted) {
      if (file.driveFileId) {
        await this.options.drive.deleteFile(file.driveFileId);
        report.deleted += 1;
      }
      await this.options.local.deleteFilePermanently(file.id);
      return;
    }

    const parentDriveId = await this.ensureParentDriveId(file.parentId);
    const localPayload = await this.readLocalPayloadBytes(file);

    if (!file.driveFileId) {
      await this.options.local.saveFileMetadata({ ...file, syncStatus: 'UPLOADING' });
      const created = await this.options.drive.createFile({
        name: file.name,
        mimeType: file.mimeType,
        parentDriveId,
        content: localPayload,
      });
      await this.options.local.saveFileMetadata({
        ...file,
        driveFileId: created.driveFileId,
        driveParentId: parentDriveId,
        driveRevisionId: created.revisionId,
        remoteModifiedTime: created.modifiedTime,
        size: created.size || localPayload.byteLength,
        syncStatus: 'SYNCED',
      });
      report.uploaded += 1;
      return;
    }

    // Check remote revision before overwriting (Section 7.5).
    const remoteMeta = await this.options.drive.getFileMetadata(file.driveFileId);
    if (!remoteMeta || remoteMeta.trashed) {
      await this.createConflictRecord(
        file,
        localPayload,
        new Uint8Array(0),
        this.nowFn().toISOString(),
        null,
      );
      report.conflicts += 1;
      return;
    }

    const remoteChanged =
      (file.driveRevisionId !== null &&
        remoteMeta.revisionId !== null &&
        remoteMeta.revisionId !== file.driveRevisionId) ||
      (file.remoteModifiedTime !== null &&
        remoteMeta.modifiedTime !== file.remoteModifiedTime &&
        remoteMeta.revisionId === null);

    if (remoteChanged) {
      const remoteBytes = await this.options.drive.downloadFile(file.driveFileId);
      await this.createConflictRecord(
        file,
        localPayload,
        remoteBytes,
        remoteMeta.modifiedTime,
        remoteMeta.revisionId,
      );
      report.conflicts += 1;
      return;
    }

    await this.options.local.saveFileMetadata({ ...file, syncStatus: 'UPLOADING' });
    const addParentId =
      file.driveParentId && file.driveParentId !== parentDriveId
        ? parentDriveId
        : undefined;
    const removeParentId =
      file.driveParentId && file.driveParentId !== parentDriveId
        ? file.driveParentId
        : undefined;

    const updated = await this.options.drive.updateFile({
      driveFileId: file.driveFileId,
      name: file.name,
      mimeType: file.mimeType,
      content: localPayload,
      addParentId,
      removeParentId,
    });

    await this.options.local.saveFileMetadata({
      ...file,
      driveParentId: parentDriveId,
      driveRevisionId: updated.revisionId,
      remoteModifiedTime: updated.modifiedTime,
      size: updated.size || localPayload.byteLength,
      syncStatus: 'SYNCED',
    });
    report.uploaded += 1;
  }

  private async pullRemoteFolder(
    localFolderId: string,
    driveFolderId: string,
    report: SyncReport,
  ): Promise<void> {
    const remoteItems = await this.options.drive.listFilesInFolder(driveFolderId);
    const localFolders = await this.options.local.listFolders(localFolderId, true);
    const localFiles = await this.options.local.listFiles(localFolderId, true);

    const remoteFolderMap = new Map<string, RemoteFileRecord>();
    const remoteFileMap = new Map<string, RemoteFileRecord>();

    for (const item of remoteItems) {
      if (item.trashed) continue;
      if (item.mimeType === FOLDER_MIME) {
        remoteFolderMap.set(item.driveFileId, item);
      } else {
        remoteFileMap.set(item.driveFileId, item);
      }
    }

    // Handle remote folders
    for (const remoteFolder of remoteFolderMap.values()) {
      let localFolder = localFolders.find(
        (f) => f.driveFolderId === remoteFolder.driveFileId,
      );
      if (!localFolder) {
        localFolder = {
          id: `drv-${remoteFolder.driveFileId}`,
          driveFolderId: remoteFolder.driveFileId,
          name: remoteFolder.name,
          parentId: localFolderId,
          driveParentId: driveFolderId,
          localModifiedTime: remoteFolder.modifiedTime,
          remoteModifiedTime: remoteFolder.modifiedTime,
          syncStatus: 'SYNCED',
          deleted: false,
          offlinePinned: false,
        };
        await this.options.local.saveFolder(localFolder);
      } else if (
        localFolder.syncStatus === 'SYNCED' &&
        localFolder.name !== remoteFolder.name
      ) {
        localFolder = {
          ...localFolder,
          name: remoteFolder.name,
          remoteModifiedTime: remoteFolder.modifiedTime,
        };
        await this.options.local.saveFolder(localFolder);
      }

      await this.pullRemoteFolder(localFolder.id, remoteFolder.driveFileId, report);
    }

    // Handle remote files
    for (const remoteFile of remoteFileMap.values()) {
      let typeInfo: { kind: 'markdown' | 'text' | 'image'; mimeType: string };
      try {
        typeInfo = resolveFileTypeInfo(remoteFile.name, remoteFile.mimeType);
      } catch {
        // Ignore unsupported file formats in Drive folder.
        continue;
      }

      const existing = localFiles.find(
        (f) => f.driveFileId === remoteFile.driveFileId && !f.deleted,
      );

      if (!existing) {
        const bytes = await this.options.drive.downloadFile(remoteFile.driveFileId);
        const newId = `drv-${remoteFile.driveFileId}`;
        if (typeInfo.kind === 'image') {
          await this.options.local.writeBinaryContent(newId, bytes);
        } else {
          await this.options.local.writeTextContent(
            newId,
            new TextDecoder().decode(bytes),
          );
        }
        await this.options.local.saveFileMetadata({
          id: newId,
          driveFileId: remoteFile.driveFileId,
          name: remoteFile.name,
          kind: typeInfo.kind,
          mimeType: typeInfo.mimeType,
          parentId: localFolderId,
          driveParentId: driveFolderId,
          driveRevisionId: remoteFile.revisionId,
          remoteModifiedTime: remoteFile.modifiedTime,
          localModifiedTime: remoteFile.modifiedTime,
          size: bytes.byteLength,
          syncStatus: 'SYNCED',
          deleted: false,
          offlinePinned: false,
          cachedLocally: true,
        });
        report.downloaded += 1;
        continue;
      }

      const remoteChanged =
        (remoteFile.revisionId !== null &&
          existing.driveRevisionId !== null &&
          remoteFile.revisionId !== existing.driveRevisionId) ||
        remoteFile.modifiedTime !== existing.remoteModifiedTime;

      if (!remoteChanged) {
        if (existing.syncStatus === 'SYNCED' && existing.name !== remoteFile.name) {
          await this.options.local.saveFileMetadata({
            ...existing,
            name: remoteFile.name,
          });
        }
        continue;
      }

      if (existing.syncStatus === 'SYNCED') {
        const bytes = await this.options.drive.downloadFile(remoteFile.driveFileId);
        if (existing.kind === 'image') {
          await this.options.local.writeBinaryContent(existing.id, bytes);
        } else {
          await this.options.local.writeTextContent(
            existing.id,
            new TextDecoder().decode(bytes),
          );
        }
        await this.options.local.saveFileMetadata({
          ...existing,
          name: remoteFile.name,
          driveRevisionId: remoteFile.revisionId,
          remoteModifiedTime: remoteFile.modifiedTime,
          localModifiedTime: remoteFile.modifiedTime,
          size: bytes.byteLength,
          cachedLocally: true,
          syncStatus: 'SYNCED',
        });
        report.downloaded += 1;
      } else if (existing.syncStatus !== 'CONFLICT') {
        const localBytes = await this.readLocalPayloadBytes(existing);
        const remoteBytes = await this.options.drive.downloadFile(remoteFile.driveFileId);
        await this.createConflictRecord(
          existing,
          localBytes,
          remoteBytes,
          remoteFile.modifiedTime,
          remoteFile.revisionId,
        );
        report.conflicts += 1;
      }
    }

    // Handle remote deletions for previously synced local files
    for (const localFile of localFiles) {
      if (
        !localFile.deleted &&
        localFile.driveFileId &&
        !remoteFileMap.has(localFile.driveFileId) &&
        localFile.syncStatus === 'SYNCED'
      ) {
        await this.options.local.deleteFilePermanently(localFile.id);
        report.deleted += 1;
      }
    }
  }

  private async readLocalPayloadBytes(file: FileMetadata): Promise<Uint8Array> {
    if (file.kind === 'image') {
      return (await this.options.local.readBinaryContent(file.id)) ?? new Uint8Array(0);
    }
    const text = (await this.options.local.readTextContent(file.id)) ?? '';
    return new TextEncoder().encode(text);
  }

  private async createConflictRecord(
    file: FileMetadata,
    localBytes: Uint8Array,
    remoteBytes: Uint8Array,
    remoteModifiedTime: string,
    remoteRevisionId: string | null,
  ): Promise<void> {
    const isText = file.kind !== 'image';
    const decoder = new TextDecoder();
    const conflict: ConflictCopy = {
      id: `conflict-${file.id}`,
      fileId: file.id,
      fileName: file.name,
      mimeType: file.mimeType,
      localContent: isText ? decoder.decode(localBytes) : localBytes,
      remoteContent: isText ? decoder.decode(remoteBytes) : remoteBytes,
      localModifiedTime: file.localModifiedTime,
      remoteModifiedTime,
      detectedAt: this.nowFn().toISOString(),
      remoteRevisionId,
    };

    await this.options.local.saveConflict(conflict);
    await this.options.local.saveFileMetadata({
      ...file,
      syncStatus: 'CONFLICT',
    });
    await this.options.local.clearPendingForEntity(file.id);
  }

  async resolveConflict(
    conflictId: string,
    choice: ConflictResolutionChoice,
  ): Promise<void> {
    const conflicts = await this.options.local.listConflicts();
    const conflict = conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;

    const file = await this.options.local.getFileMetadata(conflict.fileId);
    if (!file) {
      await this.options.local.deleteConflict(conflictId);
      return;
    }

    if (choice === 'keep-local') {
      await this.options.local.saveFileMetadata({
        ...file,
        driveRevisionId: conflict.remoteRevisionId,
        remoteModifiedTime: conflict.remoteModifiedTime,
        syncStatus: 'PENDING_UPLOAD',
      });
      await this.options.local.enqueuePendingOperation({
        id: `resolve-${file.id}-${Date.now()}`,
        entityType: 'file',
        entityId: file.id,
        opType: file.driveFileId ? 'UPDATE' : 'CREATE',
        createdAt: this.nowFn().toISOString(),
        attempts: 0,
        lastError: null,
        nextRetryAt: null,
      });
      await this.options.local.deleteConflict(conflictId);
      if (this.isOnline() && this.options.getRootDriveFolderId()) {
        await this.syncNow();
      }
      return;
    }

    if (choice === 'keep-remote') {
      let size = 0;
      if (typeof conflict.remoteContent === 'string') {
        await this.options.local.writeTextContent(file.id, conflict.remoteContent);
        size = new TextEncoder().encode(conflict.remoteContent).byteLength;
      } else {
        await this.options.local.writeBinaryContent(file.id, conflict.remoteContent);
        size = conflict.remoteContent.byteLength;
      }

      await this.options.local.saveFileMetadata({
        ...file,
        driveRevisionId: conflict.remoteRevisionId,
        remoteModifiedTime: conflict.remoteModifiedTime,
        localModifiedTime: conflict.remoteModifiedTime,
        size,
        cachedLocally: true,
        syncStatus: 'SYNCED',
      });
      await this.options.local.deleteConflict(conflictId);
      return;
    }

    // 'keep-both': retain local file and save remote version as a sibling file
    const dot = file.name.lastIndexOf('.');
    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot > 0 ? file.name.slice(dot) : '';
    const copyName = `${base} (remote copy)${ext}`;
    const copyId = `copy-${file.id}-${Date.now()}`;
    let copySize = 0;

    if (typeof conflict.remoteContent === 'string') {
      await this.options.local.writeTextContent(copyId, conflict.remoteContent);
      copySize = new TextEncoder().encode(conflict.remoteContent).byteLength;
    } else {
      await this.options.local.writeBinaryContent(copyId, conflict.remoteContent);
      copySize = conflict.remoteContent.byteLength;
    }

    await this.options.local.saveFileMetadata({
      id: copyId,
      driveFileId: null,
      name: copyName,
      kind: file.kind,
      mimeType: file.mimeType,
      parentId: file.parentId,
      driveParentId: file.driveParentId,
      driveRevisionId: null,
      remoteModifiedTime: null,
      localModifiedTime: conflict.remoteModifiedTime,
      size: copySize,
      syncStatus: 'PENDING_UPLOAD',
      deleted: false,
      offlinePinned: file.offlinePinned,
      cachedLocally: true,
    });
    await this.options.local.enqueuePendingOperation({
      id: `copy-op-${copyId}`,
      entityType: 'file',
      entityId: copyId,
      opType: 'CREATE',
      createdAt: this.nowFn().toISOString(),
      attempts: 0,
      lastError: null,
      nextRetryAt: null,
    });

    await this.options.local.saveFileMetadata({
      ...file,
      driveRevisionId: conflict.remoteRevisionId,
      remoteModifiedTime: conflict.remoteModifiedTime,
      syncStatus: 'PENDING_UPLOAD',
    });
    await this.options.local.enqueuePendingOperation({
      id: `local-op-${file.id}-${Date.now()}`,
      entityType: 'file',
      entityId: file.id,
      opType: file.driveFileId ? 'UPDATE' : 'CREATE',
      createdAt: this.nowFn().toISOString(),
      attempts: 0,
      lastError: null,
      nextRetryAt: null,
    });
    await this.options.local.deleteConflict(conflictId);
  }
}

export function isFolderMetadata(folder: FolderEntry): boolean {
  return Boolean(folder.id);
}
