import { beforeEach, describe, expect, it } from 'vitest';
import {
  InvalidFilenameError,
  ensureExtension,
  resolveFileTypeInfo,
  validateEntryName,
} from '../src/core/filenames';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import { ROOT_FOLDER_ID } from '../src/storage/providers';
import {
  DuplicateEntryError,
  LocalFirstStorageService,
  StorageNotFoundError,
} from '../src/storage/storage-service';

describe('Filename and MIME utilities', () => {
  it('validates entry names and rejects path separators or dots', () => {
    expect(validateEntryName('  Notes  ')).toBe('Notes');
    expect(() => validateEntryName('')).toThrow(InvalidFilenameError);
    expect(() => validateEntryName('.')).toThrow(InvalidFilenameError);
    expect(() => validateEntryName('..')).toThrow(InvalidFilenameError);
    expect(() => validateEntryName('a/b')).toThrow(InvalidFilenameError);
    expect(() => validateEntryName('a\\b')).toThrow(InvalidFilenameError);
  });

  it('resolves supported text and image formats accurately', () => {
    expect(resolveFileTypeInfo('Thailand.md')).toEqual({
      kind: 'markdown',
      mimeType: 'text/markdown',
    });
    expect(resolveFileTypeInfo('Shopping.txt')).toEqual({
      kind: 'text',
      mimeType: 'text/plain',
    });
    expect(resolveFileTypeInfo('beach.JPG')).toEqual({
      kind: 'image',
      mimeType: 'image/jpeg',
    });
    expect(resolveFileTypeInfo('lagoon.webp')).toEqual({
      kind: 'image',
      mimeType: 'image/webp',
    });
    expect(() => resolveFileTypeInfo('archive.zip')).toThrow(InvalidFilenameError);
  });

  it('appends expected extension when missing', () => {
    expect(ensureExtension('Ideas', 'markdown')).toBe('Ideas.md');
    expect(ensureExtension('Ideas.md', 'markdown')).toBe('Ideas.md');
    expect(ensureExtension('Shopping', 'text')).toBe('Shopping.txt');
  });
});

describe('LocalFirstStorageService', () => {
  let local: MemoryLocalProvider;
  let storage: LocalFirstStorageService;

  beforeEach(async () => {
    local = new MemoryLocalProvider();
    storage = new LocalFirstStorageService(local);
    await storage.initialize();
  });

  it('creates, reads, updates, renames, and moves Markdown and TXT documents', async () => {
    const notesFolder = await storage.createFolder('Notes');
    const mdDoc = await storage.createTextDocument({
      name: 'Thailand',
      kind: 'markdown',
      parentId: notesFolder.id,
      content: '# Islands\n\n- Koh Lanta',
    });
    expect(mdDoc.metadata.name).toBe('Thailand.md');
    expect(mdDoc.metadata.mimeType).toBe('text/markdown');
    expect(mdDoc.metadata.syncStatus).toBe('PENDING_UPLOAD');

    const txtDoc = await storage.createTextDocument({
      name: 'Shopping.txt',
      kind: 'text',
      parentId: notesFolder.id,
      content: 'Mangoes\nCoconuts',
    });
    expect(txtDoc.metadata.mimeType).toBe('text/plain');

    const updated = await storage.updateTextDocument(
      txtDoc.metadata.id,
      'Mangoes\nCoconuts\nLimes',
    );
    expect(updated.content).toBe('Mangoes\nCoconuts\nLimes');

    const loaded = await storage.readTextDocument(txtDoc.metadata.id);
    expect(loaded.content).toBe('Mangoes\nCoconuts\nLimes');

    const renamed = await storage.renameFile(mdDoc.metadata.id, 'Phuket');
    expect(renamed.name).toBe('Phuket.md');

    const moved = await storage.moveFile(renamed.id, ROOT_FOLDER_ID);
    expect(moved.parentId).toBe(ROOT_FOLDER_ID);

    const rootListing = await storage.listFolder(ROOT_FOLDER_ID);
    expect(rootListing.folders.map((f) => f.name)).toEqual(['Notes']);
    expect(rootListing.files.map((f) => f.name)).toEqual(['Phuket.md']);
  });

  it('rejects duplicate names within the same folder', async () => {
    await storage.createTextDocument({ name: 'Ideas', kind: 'markdown' });
    await expect(
      storage.createTextDocument({ name: 'ideas.md', kind: 'markdown' }),
    ).rejects.toThrow(DuplicateEntryError);
  });

  it('stores and retrieves original image bytes without alteration', async () => {
    const images = await storage.createFolder('Images');
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42]);
    const saved = await storage.saveBinaryAsset({
      name: 'palm.png',
      parentId: images.id,
      data: bytes,
    });
    expect(saved.metadata.kind).toBe('image');
    expect(saved.metadata.mimeType).toBe('image/png');
    expect(saved.metadata.size).toBe(bytes.byteLength);

    const loaded = await storage.readBinaryAsset(saved.metadata.id);
    expect(Array.from(loaded.data)).toEqual(Array.from(bytes));
  });

  it('tracks deletions explicitly for synced files and purges unsynced local-only files', async () => {
    const localOnly = await storage.createTextDocument({
      name: 'Draft',
      kind: 'markdown',
      content: 'ephemeral',
    });
    await storage.deleteFile(localOnly.metadata.id);
    await expect(storage.readTextDocument(localOnly.metadata.id)).rejects.toThrow(
      StorageNotFoundError,
    );
    expect(await local.listPendingOperations()).toHaveLength(0);

    const syncedDoc = await storage.createTextDocument({
      name: 'Synced',
      kind: 'markdown',
      content: 'cloud backed',
    });
    await local.saveFileMetadata({
      ...syncedDoc.metadata,
      driveFileId: 'drive-123',
      syncStatus: 'SYNCED',
    });
    await local.clearPendingForEntity(syncedDoc.metadata.id);

    await storage.deleteFile(syncedDoc.metadata.id);
    const metaAfterDelete = await local.getFileMetadata(syncedDoc.metadata.id);
    expect(metaAfterDelete?.deleted).toBe(true);
    const pending = await local.listPendingOperations();
    expect(pending.some((op) => op.entityId === syncedDoc.metadata.id && op.opType === 'DELETE')).toBe(
      true,
    );
  });
});
