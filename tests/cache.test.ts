import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatImageMarkdown, uploadImageAsset } from '../src/core/images';
import { CacheManager } from '../src/storage/cache-manager';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import type { RemoteDriveProvider } from '../src/storage/providers';
import { LocalFirstStorageService } from '../src/storage/storage-service';

describe('CacheManager & Offline Persistence', () => {
  let local: MemoryLocalProvider;
  let storage: LocalFirstStorageService;

  beforeEach(async () => {
    local = new MemoryLocalProvider();
    storage = new LocalFirstStorageService(local);
    await storage.initialize();
  });

  it('recovers interrupted UPLOADING and DOWNLOADING states on restart (AT-010)', async () => {
    const note = await storage.createTextDocument({
      name: 'RecoverMe',
      kind: 'markdown',
      content: 'local edits',
    });
    await local.clearPendingForEntity(note.metadata.id);
    await local.saveFileMetadata({
      ...note.metadata,
      syncStatus: 'UPLOADING',
    });

    const manager = new CacheManager(local);
    const recovered = await manager.recoverInterruptedOperations();
    expect(recovered).toBe(1);

    const meta = await local.getFileMetadata(note.metadata.id);
    expect(meta?.syncStatus).toBe('PENDING_UPLOAD');
    const ops = await local.listPendingOperations();
    expect(ops).toHaveLength(1);
    expect(ops[0].entityId).toBe(note.metadata.id);
  });

  it('pins folders offline and automatically caches referenced Markdown images (Section 6.3, AT-006)', async () => {
    const folder = await storage.createFolder('Travel');
    const imgBytes = new Uint8Array([137, 80, 78, 71, 7, 8, 9]);
    const image = await uploadImageAsset(storage, {
      name: 'island.png',
      mimeType: 'image/png',
      data: imgBytes,
    });

    const note = await storage.createTextDocument({
      name: 'Itinerary',
      kind: 'markdown',
      parentId: folder.id,
      content: `# Itinerary\n\n${formatImageMarkdown(image.metadata)}`,
    });

    // Simulate image having a remote Drive copy but not yet cached locally
    await local.saveFileMetadata({
      ...image.metadata,
      driveFileId: 'drive-img-1',
      cachedLocally: false,
      syncStatus: 'SYNCED',
    });

    const driveStub = {
      downloadFile: vi.fn(async () => imgBytes),
    } as unknown as RemoteDriveProvider;

    const manager = new CacheManager(local, driveStub);
    await manager.setFolderOfflineAvailable(folder.id, true);

    const refreshedFolder = await local.getFolder(folder.id);
    const refreshedNote = await local.getFileMetadata(note.metadata.id);
    const refreshedImage = await local.getFileMetadata(image.metadata.id);

    expect(refreshedFolder?.offlinePinned).toBe(true);
    expect(refreshedNote?.offlinePinned).toBe(true);
    expect(refreshedImage?.offlinePinned).toBe(true);
    expect(refreshedImage?.cachedLocally).toBe(true);
    expect(driveStub.downloadFile).toHaveBeenCalledWith('drive-img-1');
  });

  it('preserves pending and pinned documents when clearing evictable cache (AT-007)', async () => {
    const syncedEvictable = await storage.createTextDocument({
      name: 'Evictable',
      kind: 'text',
      content: 'remote backed',
    });
    await local.saveFileMetadata({
      ...syncedEvictable.metadata,
      driveFileId: 'drive-1',
      syncStatus: 'SYNCED',
      offlinePinned: false,
    });

    const pinned = await storage.createTextDocument({
      name: 'Pinned',
      kind: 'text',
      content: 'keep offline',
    });
    await local.saveFileMetadata({
      ...pinned.metadata,
      driveFileId: 'drive-2',
      syncStatus: 'SYNCED',
      offlinePinned: true,
    });

    const unsynced = await storage.createTextDocument({
      name: 'OfflineEdit',
      kind: 'text',
      content: 'local only changes',
    });

    const manager = new CacheManager(local);
    const evictedCount = await manager.clearEvictableCache();

    expect(evictedCount).toBe(1);
    expect((await local.getFileMetadata(syncedEvictable.metadata.id))?.cachedLocally).toBe(
      false,
    );
    expect(await local.readTextContent(syncedEvictable.metadata.id)).toBeNull();
    expect(await local.readTextContent(pinned.metadata.id)).toBe('keep offline');
    expect(await local.readTextContent(unsynced.metadata.id)).toBe('local only changes');
    expect((await local.getFileMetadata(pinned.metadata.id))?.cachedLocally).toBe(true);
    expect((await local.getFileMetadata(unsynced.metadata.id))?.cachedLocally).toBe(true);
  });
});
