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

  async getNextRetryDelayMs(): Promise<number | null> {
    const pending = await this.options.local.listPendingOperations();
    const nowMs = this.nowFn().getTime();
    let earliest: number | null = null;
    for (const op of pending) {
      if (!op.nextRetryAt) {
        return 0;
      }
      const retryMs = new Date(op.nextRetryAt).getTime();
      const delay = Math.max(0, retryMs - nowMs);
      if (earliest === null || delay < earliest) {
        earliest = delay;
      }
    }
    return earliest;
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
    // If switching from a different Drive folder, unlink old Drive IDs instead of wiping local notes.
    const localRoot = await this.options.local.getFolder(ROOT_FOLDER_ID);
    if (localRoot && localRoot.driveFolderId !== rootDriveId) {
      if (localRoot.driveFolderId !== null) {
        await this.detachFromPreviousDriveFolder();
      }
      await this.options.local.saveFolder({
        ...localRoot,
        driveFolderId: rootDriveId,
        syncStatus: 'SYNCED',
      });
    }

    // 1. Push pending local operations (deduplicated per entity).
    await this.pushPendingOperations(report);

    // 2. Pull remote tree changes across the entire library.
    const seenRemoteFolderIds = new Set<string>([rootDriveId]);
    const seenRemoteFileIds = new Set<string>();
    await this.pullRemoteFolder(
      ROOT_FOLDER_ID,
      rootDriveId,
      report,
      seenRemoteFolderIds,
      seenRemoteFileIds,
    );

    // 3. Reconcile deletions only after explicit per-item verification with Drive.
    await this.reconcileRemoteDeletions(seenRemoteFolderIds, seenRemoteFileIds, report);

    return report;
  }

  private async detachFromPreviousDriveFolder(): Promise<void> {
    const nowIso = this.nowFn().toISOString();
    const [folders, files] = await Promise.all([
      this.options.local.listAllFolders(true),
      this.options.local.listAllFiles(true),
    ]);

    for (const folder of folders) {
      if (folder.id === ROOT_FOLDER_ID) continue;
      if (folder.deleted) {
        await this.options.local.clearPendingForEntity(folder.id);
        await this.options.local.deleteFolderPermanently(folder.id);
        continue;
      }
      await this.options.local.saveFolder({
        ...folder,
        driveFolderId: null,
        driveParentId: null,
        remoteModifiedTime: null,
        syncStatus: 'PENDING_UPLOAD',
      });
      await this.options.local.clearPendingForEntity(folder.id);
      await this.options.local.enqueuePendingOperation({
        id: `rebind-folder-${folder.id}-${Date.now()}`,
        entityType: 'folder',
        entityId: folder.id,
        opType: 'CREATE',
        createdAt: nowIso,
        attempts: 0,
        lastError: null,
        nextRetryAt: null,
      });
    }

    for (const file of files) {
      if (file.deleted) {
        await this.options.local.clearPendingForEntity(file.id);
        await this.options.local.deleteFilePermanently(file.id);
        continue;
      }
      await this.options.local.saveFileMetadata({
        ...file,
        driveFileId: null,
        driveParentId: null,
        driveRevisionId: null,
        remoteModifiedTime: null,
        syncStatus: 'PENDING_UPLOAD',
      });
      await this.options.local.clearPendingForEntity(file.id);
      await this.options.local.enqueuePendingOperation({
        id: `rebind-file-${file.id}-${Date.now()}`,
        entityType: 'file',
        entityId: file.id,
        opType: 'CREATE',
        createdAt: nowIso,
        attempts: 0,
        lastError: null,
        nextRetryAt: null,
      });
    }
  }

  private async pushPendingOperations(report: SyncReport): Promise<void> {
    const pending = await this.options.local.listPendingOperations();
    const now = this.nowFn();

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
        const shouldClear =
          op.entityType === 'folder'
            ? await this.syncFolderEntity(op.entityId, report)
            : await this.syncFileEntity(op.entityId, report);
        if (shouldClear) {
          await this.options.local.clearPendingForEntity(op.entityId);
        }
      } catch (err) {
        report.errors += 1;
        const message = err instanceof Error ? err.message : 'Sync operation failed';
        const nextAttempts = op.attempts + 1;
        const nextRetryAt = new Date(
          now.getTime() + computeBackoffMs(nextAttempts),
        ).toISOString();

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

    const existingRemote = await this.findExistingRemoteFolder(parent.name, grandParentDriveId);
    const resolved =
      existingRemote ??
      (await this.options.drive.createFolder(parent.name, grandParentDriveId));

    await this.options.local.saveFolder({
      ...parent,
      driveFolderId: resolved.id,
      driveParentId: grandParentDriveId,
      remoteModifiedTime: resolved.modifiedTime,
      syncStatus: 'SYNCED',
    });
    return resolved.id;
  }

  private async findExistingRemoteFolder(name: string, parentDriveId: string | null) {
    const siblings = await this.options.drive.listFolders(parentDriveId);
    return siblings.find((f) => f.name.toLowerCase() === name.toLowerCase()) ?? null;
  }

  private async syncFolderEntity(folderId: string, report: SyncReport): Promise<boolean> {
    const folder = await this.options.local.getFolder(folderId);
    if (!folder) return true;

    if (folder.deleted) {
      if (folder.driveFolderId) {
        // Never trash a Drive folder if it contains non-Folium/hidden files.
        const remoteChildren = await this.options.drive.listFilesInFolder(folder.driveFolderId);
        const hasHiddenOrUnknownFiles = remoteChildren.some((item) => {
          if (item.trashed) return false;
          if (item.mimeType === FOLDER_MIME) return false;
          try {
            resolveFileTypeInfo(item.name, item.mimeType);
            return false;
          } catch {
            return true;
          }
        });
        if (!hasHiddenOrUnknownFiles) {
          await this.options.drive.deleteFile(folder.driveFolderId);
          report.deleted += 1;
        }
      }
      await this.options.local.deleteFolderPermanently(folder.id);
      return true;
    }

    const parentDriveId = folder.parentId
      ? await this.ensureParentDriveId(folder.parentId)
      : this.options.getRootDriveFolderId();

    if (!folder.driveFolderId) {
      const existingRemote = await this.findExistingRemoteFolder(folder.name, parentDriveId);
      const resolved =
        existingRemote ?? (await this.options.drive.createFolder(folder.name, parentDriveId));
      await this.options.local.saveFolder({
        ...folder,
        driveFolderId: resolved.id,
        driveParentId: parentDriveId,
        remoteModifiedTime: resolved.modifiedTime,
        syncStatus: 'SYNCED',
      });
      report.uploaded += 1;
      return true;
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
    return true;
  }

  private async syncFileEntity(fileId: string, report: SyncReport): Promise<boolean> {
    const file = await this.options.local.getFileMetadata(fileId);
    if (!file) return true;

    if (file.deleted) {
      if (file.driveFileId) {
        const remoteMeta = await this.options.drive.getFileMetadata(file.driveFileId);
        if (remoteMeta && !remoteMeta.trashed) {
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
              new Uint8Array(0),
              remoteBytes,
              remoteMeta.modifiedTime,
              remoteMeta.revisionId,
              false,
            );
            report.conflicts += 1;
            return true;
          }
          await this.options.drive.deleteFile(file.driveFileId);
          report.deleted += 1;
        }
      }
      await this.options.local.deleteFilePermanently(file.id);
      return true;
    }

    const uploadStartModifiedTime = file.localModifiedTime;
    const parentDriveId = await this.ensureParentDriveId(file.parentId);
    const localPayload = await this.readLocalPayloadBytes(file);

    if (!file.driveFileId) {
      let reservedId: string | undefined;
      if (this.options.drive.generateIds) {
        const ids = await this.options.drive.generateIds(1);
        reservedId = ids[0];
      }

      await this.options.local.saveFileMetadata({
        ...file,
        driveFileId: reservedId ?? null,
        syncStatus: 'UPLOADING',
      });

      const created = await this.options.drive.createFile({
        id: reservedId,
        name: file.name,
        mimeType: file.mimeType,
        parentDriveId,
        content: localPayload,
      });

      return this.finalizeUploadedFile(
        fileId,
        uploadStartModifiedTime,
        parentDriveId,
        created,
        localPayload.byteLength,
        report,
      );
    }

    const remoteMeta = await this.options.drive.getFileMetadata(file.driveFileId);
    if (!remoteMeta && file.driveRevisionId === null && file.remoteModifiedTime === null) {
      // Reserved Drive ID whose initial createFile did not reach Drive: create with same ID.
      await this.options.local.saveFileMetadata({ ...file, syncStatus: 'UPLOADING' });
      const created = await this.options.drive.createFile({
        id: file.driveFileId,
        name: file.name,
        mimeType: file.mimeType,
        parentDriveId,
        content: localPayload,
      });
      return this.finalizeUploadedFile(
        fileId,
        uploadStartModifiedTime,
        parentDriveId,
        created,
        localPayload.byteLength,
        report,
      );
    }

    if (!remoteMeta || remoteMeta.trashed) {
      await this.createConflictRecord(
        file,
        localPayload,
        new Uint8Array(0),
        this.nowFn().toISOString(),
        null,
        true,
      );
      report.conflicts += 1;
      return true;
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
        false,
      );
      report.conflicts += 1;
      return true;
    }

    await this.options.local.saveFileMetadata({ ...file, syncStatus: 'UPLOADING' });
    const currentRemoteParent = remoteMeta.driveParentId ?? file.driveParentId;
    const addParentId =
      currentRemoteParent && currentRemoteParent !== parentDriveId
        ? parentDriveId
        : undefined;
    const removeParentId =
      currentRemoteParent && currentRemoteParent !== parentDriveId
        ? currentRemoteParent
        : undefined;

    const updated = await this.options.drive.updateFile({
      driveFileId: file.driveFileId,
      name: file.name,
      mimeType: file.mimeType,
      content: localPayload,
      addParentId,
      removeParentId,
    });

    return this.finalizeUploadedFile(
      fileId,
      uploadStartModifiedTime,
      parentDriveId,
      updated,
      localPayload.byteLength,
      report,
    );
  }

  private async finalizeUploadedFile(
    fileId: string,
    uploadStartModifiedTime: string,
    parentDriveId: string,
    remote: RemoteFileRecord,
    payloadByteLength: number,
    report: SyncReport,
  ): Promise<boolean> {
    const latestLocal = await this.options.local.getFileMetadata(fileId);
    if (!latestLocal) return true;

    const editedDuringUpload =
      latestLocal.localModifiedTime !== uploadStartModifiedTime || latestLocal.deleted;

    await this.options.local.saveFileMetadata({
      ...latestLocal,
      driveFileId: remote.driveFileId,
      driveParentId: parentDriveId,
      driveRevisionId: remote.revisionId,
      remoteModifiedTime: remote.modifiedTime,
      size: editedDuringUpload ? latestLocal.size : remote.size || payloadByteLength,
      syncStatus: editedDuringUpload ? 'PENDING_UPLOAD' : 'SYNCED',
    });
    report.uploaded += 1;

    // Keep pending operation queued if newer edits arrived while uploading.
    return !editedDuringUpload;
  }

  private async pullRemoteFolder(
    localFolderId: string,
    driveFolderId: string,
    report: SyncReport,
    seenRemoteFolderIds: Set<string>,
    seenRemoteFileIds: Set<string>,
  ): Promise<void> {
    const remoteItems = await this.options.drive.listFilesInFolder(driveFolderId);
    const [allLocalFolders, allLocalFiles] = await Promise.all([
      this.options.local.listAllFolders(true),
      this.options.local.listAllFiles(true),
    ]);

    const remoteFolderMap = new Map<string, RemoteFileRecord>();
    const remoteFileMap = new Map<string, RemoteFileRecord>();

    for (const item of remoteItems) {
      if (item.trashed) continue;
      if (item.mimeType === FOLDER_MIME) {
        remoteFolderMap.set(item.driveFileId, item);
        seenRemoteFolderIds.add(item.driveFileId);
      } else {
        remoteFileMap.set(item.driveFileId, item);
        seenRemoteFileIds.add(item.driveFileId);
      }
    }

    // Handle remote folders across the whole library
    for (const remoteFolder of remoteFolderMap.values()) {
      let localFolder = allLocalFolders.find(
        (f) => f.driveFolderId === remoteFolder.driveFileId,
      );
      if (localFolder?.deleted) {
        continue;
      }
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
        (localFolder.name !== remoteFolder.name || localFolder.parentId !== localFolderId)
      ) {
        localFolder = {
          ...localFolder,
          name: remoteFolder.name,
          parentId: localFolderId,
          driveParentId: driveFolderId,
          remoteModifiedTime: remoteFolder.modifiedTime,
        };
        await this.options.local.saveFolder(localFolder);
      }

      await this.pullRemoteFolder(
        localFolder.id,
        remoteFolder.driveFileId,
        report,
        seenRemoteFolderIds,
        seenRemoteFileIds,
      );
    }

    // Handle remote files across the whole library
    for (const remoteFile of remoteFileMap.values()) {
      let typeInfo: { kind: 'markdown' | 'text' | 'image'; mimeType: string };
      try {
        typeInfo = resolveFileTypeInfo(remoteFile.name, remoteFile.mimeType);
      } catch {
        continue;
      }

      const existing = allLocalFiles.find(
        (f) => f.driveFileId === remoteFile.driveFileId,
      );

      // Do not resurrect files that have a pending/failed local deletion.
      if (existing?.deleted) {
        continue;
      }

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

      const movedOnDrive =
        existing.syncStatus === 'SYNCED' && existing.parentId !== localFolderId;

      const remoteChanged =
        (remoteFile.revisionId !== null &&
          existing.driveRevisionId !== null &&
          remoteFile.revisionId !== existing.driveRevisionId) ||
        remoteFile.modifiedTime !== existing.remoteModifiedTime;

      if (!remoteChanged) {
        if (
          existing.syncStatus === 'SYNCED' &&
          (existing.name !== remoteFile.name || movedOnDrive)
        ) {
          await this.options.local.saveFileMetadata({
            ...existing,
            name: remoteFile.name,
            parentId: localFolderId,
            driveParentId: driveFolderId,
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
          parentId: localFolderId,
          driveParentId: driveFolderId,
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
          false,
        );
        report.conflicts += 1;
      }
    }
  }

  private async reconcileRemoteDeletions(
    seenRemoteFolderIds: Set<string>,
    seenRemoteFileIds: Set<string>,
    report: SyncReport,
  ): Promise<void> {
    const [allFiles, allFolders] = await Promise.all([
      this.options.local.listAllFiles(false),
      this.options.local.listAllFolders(false),
    ]);

    for (const localFile of allFiles) {
      if (
        localFile.driveFileId &&
        !seenRemoteFileIds.has(localFile.driveFileId) &&
        localFile.syncStatus === 'SYNCED'
      ) {
        const remoteMeta = await this.options.drive.getFileMetadata(localFile.driveFileId);
        if (!remoteMeta || remoteMeta.trashed) {
          await this.options.local.deleteFilePermanently(localFile.id);
          report.deleted += 1;
        }
      }
    }

    // Remove synced folders deleted on Drive (deepest first) if no unsynced children remain.
    const missingFolders = allFolders
      .filter(
        (f) =>
          f.id !== ROOT_FOLDER_ID &&
          f.driveFolderId &&
          !seenRemoteFolderIds.has(f.driveFolderId) &&
          f.syncStatus === 'SYNCED',
      )
      .reverse();

    for (const folder of missingFolders) {
      if (!folder.driveFolderId) continue;
      const remoteFolder = await this.options.drive.getFolder(folder.driveFolderId);
      if (!remoteFolder) {
        const [remainingFiles, remainingSubfolders] = await Promise.all([
          this.options.local.listFiles(folder.id, false),
          this.options.local.listFolders(folder.id, false),
        ]);
        if (remainingFiles.length === 0 && remainingSubfolders.length === 0) {
          await this.options.local.deleteFolderPermanently(folder.id);
        }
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
    remoteDeleted = false,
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
      remoteDeleted,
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
      // If the remote file was deleted/trashed, clear driveFileId so keep-local uploads as new.
      const wasRemoteDeleted = Boolean(conflict.remoteDeleted);
      await this.options.local.saveFileMetadata({
        ...file,
        driveFileId: wasRemoteDeleted ? null : file.driveFileId,
        driveRevisionId: wasRemoteDeleted ? null : conflict.remoteRevisionId,
        remoteModifiedTime: wasRemoteDeleted ? null : conflict.remoteModifiedTime,
        syncStatus: 'PENDING_UPLOAD',
      });
      await this.options.local.enqueuePendingOperation({
        id: `resolve-${file.id}-${Date.now()}`,
        entityType: 'file',
        entityId: file.id,
        opType: file.deleted ? 'DELETE' : !wasRemoteDeleted && file.driveFileId ? 'UPDATE' : 'CREATE',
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
        deleted: false,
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

    const wasRemoteDeleted = Boolean(conflict.remoteDeleted);
    await this.options.local.saveFileMetadata({
      ...file,
      deleted: false,
      driveFileId: wasRemoteDeleted ? null : file.driveFileId,
      driveRevisionId: wasRemoteDeleted ? null : conflict.remoteRevisionId,
      remoteModifiedTime: wasRemoteDeleted ? null : conflict.remoteModifiedTime,
      syncStatus: 'PENDING_UPLOAD',
    });
    await this.options.local.enqueuePendingOperation({
      id: `local-op-${file.id}-${Date.now()}`,
      entityType: 'file',
      entityId: file.id,
      opType: !wasRemoteDeleted && file.driveFileId ? 'UPDATE' : 'CREATE',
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
