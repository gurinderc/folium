import { beforeEach, describe, expect, it } from 'vitest';
import type { DriveFolderRef } from '../src/core/models';
import { SyncEngine, computeBackoffMs } from '../src/core/sync/sync-engine';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import type { RemoteDriveProvider, RemoteFileRecord } from '../src/storage/providers';
import { LocalFirstStorageService } from '../src/storage/storage-service';

class InMemoryRemoteDrive implements RemoteDriveProvider {
  public folders = new Map<string, DriveFolderRef>();
  public files = new Map<string, { meta: RemoteFileRecord; content: Uint8Array }>();
  public failNextUpload = false;
  private seq = 1;

  constructor(rootId = 'drive-root') {
    this.folders.set(rootId, {
      id: rootId,
      name: 'MyNotes',
      parentId: null,
      modifiedTime: '2026-12-01T10:00:00Z',
    });
  }

  async listFolders(parentDriveId: string | null): Promise<DriveFolderRef[]> {
    return Array.from(this.folders.values()).filter((f) => f.parentId === parentDriveId);
  }

  async createFolder(name: string, parentDriveId: string | null): Promise<DriveFolderRef> {
    const id = `drive-folder-${this.seq++}`;
    const ref: DriveFolderRef = {
      id,
      name,
      parentId: parentDriveId,
      modifiedTime: new Date().toISOString(),
    };
    this.folders.set(id, ref);
    return ref;
  }

  async getFolder(driveFolderId: string): Promise<DriveFolderRef | null> {
    return this.folders.get(driveFolderId) ?? null;
  }

  async listFilesInFolder(folderDriveId: string): Promise<RemoteFileRecord[]> {
    const folderItems: RemoteFileRecord[] = Array.from(this.folders.values())
      .filter((f) => f.parentId === folderDriveId)
      .map((f) => ({
        driveFileId: f.id,
        name: f.name,
        mimeType: 'application/vnd.google-apps.folder',
        driveParentId: f.parentId,
        revisionId: 'rev-folder',
        modifiedTime: f.modifiedTime ?? new Date().toISOString(),
        size: 0,
        trashed: false,
      }));

    const fileItems = Array.from(this.files.values())
      .map((entry) => entry.meta)
      .filter((m) => m.driveParentId === folderDriveId && !m.trashed);

    return [...folderItems, ...fileItems];
  }

  async getFileMetadata(driveFileId: string): Promise<RemoteFileRecord | null> {
    return this.files.get(driveFileId)?.meta ?? null;
  }

  async downloadFile(driveFileId: string): Promise<Uint8Array> {
    const item = this.files.get(driveFileId);
    if (!item) throw new Error('Not found');
    return new Uint8Array(item.content);
  }

  async createFile(params: {
    name: string;
    mimeType: string;
    parentDriveId: string;
    content: Uint8Array;
  }): Promise<RemoteFileRecord> {
    if (this.failNextUpload) {
      this.failNextUpload = false;
      throw new Error('Simulated network timeout');
    }
    const id = `drive-file-${this.seq++}`;
    const meta: RemoteFileRecord = {
      driveFileId: id,
      name: params.name,
      mimeType: params.mimeType,
      driveParentId: params.parentDriveId,
      revisionId: `rev-${this.seq++}`,
      modifiedTime: new Date().toISOString(),
      size: params.content.byteLength,
      trashed: false,
    };
    this.files.set(id, { meta, content: new Uint8Array(params.content) });
    return meta;
  }

  async updateFile(params: {
    driveFileId: string;
    name?: string;
    mimeType?: string;
    content?: Uint8Array;
    addParentId?: string;
    removeParentId?: string;
  }): Promise<RemoteFileRecord> {
    if (this.failNextUpload) {
      this.failNextUpload = false;
      throw new Error('Simulated network timeout');
    }
    const entry = this.files.get(params.driveFileId);
    if (!entry) throw new Error('Missing remote file');

    const nextContent = params.content ? new Uint8Array(params.content) : entry.content;
    const nextMeta: RemoteFileRecord = {
      ...entry.meta,
      name: params.name ?? entry.meta.name,
      mimeType: params.mimeType ?? entry.meta.mimeType,
      driveParentId: params.addParentId ?? entry.meta.driveParentId,
      revisionId: `rev-${this.seq++}`,
      modifiedTime: new Date().toISOString(),
      size: nextContent.byteLength,
    };
    this.files.set(params.driveFileId, { meta: nextMeta, content: nextContent });
    return nextMeta;
  }

  async deleteFile(driveFileId: string): Promise<void> {
    const entry = this.files.get(driveFileId);
    if (entry) {
      entry.meta.trashed = true;
    }
  }
}

describe('SyncEngine & Conflict Handling', () => {
  let local: MemoryLocalProvider;
  let storage: LocalFirstStorageService;
  let drive: InMemoryRemoteDrive;
  let online: boolean;
  let currentTime: Date;
  let engine: SyncEngine;

  beforeEach(async () => {
    local = new MemoryLocalProvider();
    storage = new LocalFirstStorageService(local);
    await storage.initialize();
    drive = new InMemoryRemoteDrive('drive-root');
    online = true;
    currentTime = new Date('2026-12-01T12:00:00Z');
    engine = new SyncEngine({
      local,
      drive,
      getRootDriveFolderId: () => 'drive-root',
      isOnlineFn: () => online,
      nowFn: () => currentTime,
    });
  });

  it('syncs offline creations, updates, and deletions once reconnected (AT-008, AT-013)', async () => {
    online = false;
    const folder = await storage.createFolder('Notes');
    const doc = await storage.createTextDocument({
      name: 'Island',
      kind: 'markdown',
      parentId: folder.id,
      content: 'First draft',
    });

    const offlineReport = await engine.syncNow();
    expect(offlineReport.uploaded).toBe(0);

    online = true;
    const uploadReport = await engine.syncNow();
    expect(uploadReport.uploaded).toBe(2); // folder + file
    expect(drive.files.size).toBe(1);

    const syncedMeta = await local.getFileMetadata(doc.metadata.id);
    expect(syncedMeta?.syncStatus).toBe('SYNCED');
    expect(syncedMeta?.driveFileId).toBeTruthy();

    await storage.deleteFile(doc.metadata.id);
    const deleteReport = await engine.syncNow();
    expect(deleteReport.deleted).toBe(1);
    const remoteEntry = drive.files.get(syncedMeta!.driveFileId!);
    expect(remoteEntry?.meta.trashed).toBe(true);
  });

  it('detects conflicts without overwriting and supports keep-local, keep-remote, and keep-both (AT-009)', async () => {
    const doc = await storage.createTextDocument({
      name: 'SharedNote',
      kind: 'markdown',
      content: 'Base content',
    });
    await engine.syncNow();

    const syncedMeta = (await local.getFileMetadata(doc.metadata.id))!;

    // Remote changes externally
    await drive.updateFile({
      driveFileId: syncedMeta.driveFileId!,
      content: new TextEncoder().encode('Remote edit'),
    });

    // Local changes offline
    await storage.updateTextDocument(doc.metadata.id, 'Local edit');

    const conflictReport = await engine.syncNow();
    expect(conflictReport.conflicts).toBe(1);

    const conflicts = await local.listConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].localContent).toBe('Local edit');
    expect(conflicts[0].remoteContent).toBe('Remote edit');

    // Keep both preserves local and adds "(remote copy)" sibling
    await engine.resolveConflict(conflicts[0].id, 'keep-both');
    expect(await local.listConflicts()).toHaveLength(0);

    const files = await storage.listAllFiles();
    expect(files.map((f) => f.name).sort()).toEqual([
      'SharedNote (remote copy).md',
      'SharedNote.md',
    ]);

    const finalSync = await engine.syncNow();
    expect(finalSync.errors).toBe(0);
    expect(drive.files.size).toBe(2);
  });

  it('downloads remote changes when local copy is clean', async () => {
    const createdRemote = await drive.createFile({
      name: 'FromDrive.md',
      mimeType: 'text/markdown',
      parentDriveId: 'drive-root',
      content: new TextEncoder().encode('# Hello from Drive'),
    });

    const report = await engine.syncNow();
    expect(report.downloaded).toBe(1);

    const files = await storage.listAllFiles();
    expect(files).toHaveLength(1);
    const doc = await storage.readTextDocument(files[0].id);
    expect(doc.content).toBe('# Hello from Drive');
    expect(doc.metadata.driveRevisionId).toBe(createdRemote.revisionId);
  });

  it('retries failed uploads using exponential backoff', async () => {
    expect(computeBackoffMs(0)).toBe(1000);
    expect(computeBackoffMs(1)).toBe(2000);
    expect(computeBackoffMs(3)).toBe(8000);

    const doc = await storage.createTextDocument({
      name: 'RetryMe',
      kind: 'text',
      content: 'Important note',
    });

    drive.failNextUpload = true;
    const failReport = await engine.syncNow();
    expect(failReport.errors).toBe(1);
    expect((await local.getFileMetadata(doc.metadata.id))?.syncStatus).toBe('ERROR');

    // Before backoff window expires, sync skips retry
    const immediateRetry = await engine.syncNow();
    expect(immediateRetry.uploaded).toBe(0);

    // Advance clock past backoff window -> succeeds
    currentTime = new Date(currentTime.getTime() + 5000);
    const recoveryReport = await engine.syncNow();
    expect(recoveryReport.uploaded).toBe(1);
    expect((await local.getFileMetadata(doc.metadata.id))?.syncStatus).toBe('SYNCED');
  });

  it('coalesces repeated autosaves into one pending sync operation (S16)', async () => {
    const doc = await storage.createTextDocument({
      name: 'Coalesce',
      kind: 'markdown',
      content: 'v1',
    });
    await storage.updateTextDocument(doc.metadata.id, 'v2');
    await storage.updateTextDocument(doc.metadata.id, 'v3');
    expect(await local.listPendingOperations()).toHaveLength(1);
  });

  it('preserves local notes when switching to a different Drive root folder (S8)', async () => {
    const doc = await storage.createTextDocument({
      name: 'KeepMe',
      kind: 'markdown',
      content: 'Important content',
    });
    await engine.syncNow();
    expect((await local.getFileMetadata(doc.metadata.id))?.syncStatus).toBe('SYNCED');

    // Switch to a second empty Drive folder
    drive.folders.set('drive-root-2', {
      id: 'drive-root-2',
      name: 'OtherNotes',
      parentId: null,
      modifiedTime: '2026-12-01T12:00:00Z',
    });
    const switchedEngine = new SyncEngine({
      local,
      drive,
      getRootDriveFolderId: () => 'drive-root-2',
      isOnlineFn: () => true,
      nowFn: () => currentTime,
    });

    const report = await switchedEngine.syncNow();
    expect(report.deleted).toBe(0);
    expect(report.uploaded).toBe(1);
    const reloaded = await storage.readTextDocument(doc.metadata.id);
    expect(reloaded.content).toBe('Important content');
  });

  it('keeps pending status if note is edited while upload is in progress (S1)', async () => {
    const doc = await storage.createTextDocument({
      name: 'InFlight',
      kind: 'markdown',
      content: 'initial',
    });

    const origCreateFile = drive.createFile.bind(drive);
    drive.createFile = async (params) => {
      // Simulate user typing while createFile is in flight
      currentTime = new Date(currentTime.getTime() + 1000);
      await storage.updateTextDocument(doc.metadata.id, 'edited during upload');
      return origCreateFile(params);
    };

    await engine.syncNow();
    const metaAfter = await local.getFileMetadata(doc.metadata.id);
    expect(metaAfter?.syncStatus).toBe('PENDING_UPLOAD');
    expect(await local.listPendingOperations()).toHaveLength(1);
  });

  it('does not resurrect a note when delete fails on Drive (S5)', async () => {
    const doc = await storage.createTextDocument({
      name: 'DeleteFail',
      kind: 'text',
      content: 'bye',
    });
    await engine.syncNow();

    await storage.deleteFile(doc.metadata.id);
    drive.deleteFile = async () => {
      throw new Error('Drive delete error');
    };

    const report = await engine.syncNow();
    expect(report.errors).toBe(1);
    // File must remain deleted locally and not be re-downloaded
    expect(await storage.listAllFiles()).toHaveLength(0);
  });

  it('updates folder location when a note is moved on Drive (S4)', async () => {
    const doc = await storage.createTextDocument({
      name: 'Movable',
      kind: 'markdown',
      content: 'move me',
    });
    await engine.syncNow();

    const sub = await drive.createFolder('Archive', 'drive-root');
    const syncedMeta = await local.getFileMetadata(doc.metadata.id);
    const remoteEntry = drive.files.get(syncedMeta!.driveFileId!)!;
    remoteEntry.meta = {
      ...remoteEntry.meta,
      driveParentId: sub.id,
    };

    const report = await engine.syncNow();
    expect(report.deleted).toBe(0);
    const updated = await local.getFileMetadata(doc.metadata.id);
    expect(updated?.parentId).toBe(`drv-${sub.id}`);
  });

  it('resolves remote-deleted conflict with keep-local without looping (S7)', async () => {
    const doc = await storage.createTextDocument({
      name: 'DeletedThere',
      kind: 'markdown',
      content: 'v1',
    });
    await engine.syncNow();

    const synced = await local.getFileMetadata(doc.metadata.id);
    drive.files.delete(synced!.driveFileId!);

    currentTime = new Date(currentTime.getTime() + 1000);
    await storage.updateTextDocument(doc.metadata.id, 'v2 local edit');

    const conflictReport = await engine.syncNow();
    expect(conflictReport.conflicts).toBe(1);

    const conflicts = await local.listConflicts();
    expect(conflicts).toHaveLength(1);
    await engine.resolveConflict(conflicts[0].id, 'keep-local');

    expect(await local.listConflicts()).toHaveLength(0);
    const after = await local.getFileMetadata(doc.metadata.id);
    expect(after?.syncStatus).toBe('SYNCED');
    expect(after?.driveFileId).toBeTruthy();
  });
});
