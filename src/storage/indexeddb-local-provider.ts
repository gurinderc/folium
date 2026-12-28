import type {
  ConflictCopy,
  FileMetadata,
  FolderEntry,
  PendingOperation,
} from '@core/models';
import type { LocalFileProvider } from './providers';

const DB_NAME = 'folium-local-store';
const DB_VERSION = 1;

const STORES = {
  folders: 'folders',
  metadata: 'metadata',
  texts: 'texts',
  binaries: 'binaries',
  pendingSync: 'pendingSync',
  conflicts: 'conflicts',
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class IndexedDbLocalProvider implements LocalFileProvider {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly dbName: string;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
  }

  async initialize(): Promise<void> {
    await this.getDb();
  }

  private getDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB is not available in this environment.'));
    }

    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const storeName of Object.values(STORES)) {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName);
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
    });

    return this.dbPromise;
  }

  private async getByKey<T>(storeName: StoreName, key: string): Promise<T | null> {
    const db = await this.getDb();
    const tx = db.transaction(storeName, 'readonly');
    const result = await requestToPromise<T | undefined>(tx.objectStore(storeName).get(key));
    return result ?? null;
  }

  private async getAll<T>(storeName: StoreName): Promise<T[]> {
    const db = await this.getDb();
    const tx = db.transaction(storeName, 'readonly');
    return requestToPromise<T[]>(tx.objectStore(storeName).getAll());
  }

  private async putByKey<T>(storeName: StoreName, key: string, value: T): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value, key);
    await transactionDone(tx);
  }

  private async deleteByKey(storeName: StoreName, key: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    await transactionDone(tx);
  }

  async getFolder(folderId: string): Promise<FolderEntry | null> {
    return this.getByKey<FolderEntry>(STORES.folders, folderId);
  }

  async listFolders(parentId: string, includeDeleted = false): Promise<FolderEntry[]> {
    const all = await this.getAll<FolderEntry>(STORES.folders);
    return all
      .filter((f) => f.parentId === parentId && (includeDeleted || !f.deleted))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listAllFolders(includeDeleted = false): Promise<FolderEntry[]> {
    const all = await this.getAll<FolderEntry>(STORES.folders);
    return all.filter((f) => includeDeleted || !f.deleted);
  }

  async saveFolder(folder: FolderEntry): Promise<void> {
    await this.putByKey(STORES.folders, folder.id, folder);
  }

  async deleteFolderPermanently(folderId: string): Promise<void> {
    await this.deleteByKey(STORES.folders, folderId);
  }

  async getFileMetadata(fileId: string): Promise<FileMetadata | null> {
    return this.getByKey<FileMetadata>(STORES.metadata, fileId);
  }

  async listFiles(parentId: string, includeDeleted = false): Promise<FileMetadata[]> {
    const all = await this.getAll<FileMetadata>(STORES.metadata);
    return all
      .filter((f) => f.parentId === parentId && (includeDeleted || !f.deleted))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listAllFiles(includeDeleted = false): Promise<FileMetadata[]> {
    const all = await this.getAll<FileMetadata>(STORES.metadata);
    return all.filter((f) => includeDeleted || !f.deleted);
  }

  async saveFileMetadata(metadata: FileMetadata): Promise<void> {
    await this.putByKey(STORES.metadata, metadata.id, metadata);
  }

  async deleteFilePermanently(fileId: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction([STORES.metadata, STORES.texts, STORES.binaries], 'readwrite');
    tx.objectStore(STORES.metadata).delete(fileId);
    tx.objectStore(STORES.texts).delete(fileId);
    tx.objectStore(STORES.binaries).delete(fileId);
    await transactionDone(tx);
  }

  async readTextContent(fileId: string): Promise<string | null> {
    return this.getByKey<string>(STORES.texts, fileId);
  }

  async writeTextContent(fileId: string, content: string): Promise<void> {
    await this.putByKey(STORES.texts, fileId, content);
  }

  async readBinaryContent(fileId: string): Promise<Uint8Array | null> {
    const buf = await this.getByKey<ArrayBuffer | Uint8Array>(STORES.binaries, fileId);
    if (!buf) return null;
    return buf instanceof Uint8Array ? new Uint8Array(buf) : new Uint8Array(buf);
  }

  async writeBinaryContent(fileId: string, data: Uint8Array): Promise<void> {
    await this.putByKey(STORES.binaries, fileId, new Uint8Array(data));
  }

  async evictCachedContent(fileId: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction([STORES.texts, STORES.binaries], 'readwrite');
    tx.objectStore(STORES.texts).delete(fileId);
    tx.objectStore(STORES.binaries).delete(fileId);
    await transactionDone(tx);
  }

  async listPendingOperations(): Promise<PendingOperation[]> {
    const all = await this.getAll<PendingOperation>(STORES.pendingSync);
    return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async enqueuePendingOperation(op: PendingOperation): Promise<void> {
    await this.putByKey(STORES.pendingSync, op.id, op);
  }

  async removePendingOperation(opId: string): Promise<void> {
    await this.deleteByKey(STORES.pendingSync, opId);
  }

  async clearPendingForEntity(entityId: string): Promise<void> {
    const ops = await this.listPendingOperations();
    const db = await this.getDb();
    const tx = db.transaction(STORES.pendingSync, 'readwrite');
    const store = tx.objectStore(STORES.pendingSync);
    for (const op of ops) {
      if (op.entityId === entityId) {
        store.delete(op.id);
      }
    }
    await transactionDone(tx);
  }

  async listConflicts(): Promise<ConflictCopy[]> {
    return this.getAll<ConflictCopy>(STORES.conflicts);
  }

  async saveConflict(conflict: ConflictCopy): Promise<void> {
    await this.putByKey(STORES.conflicts, conflict.id, conflict);
  }

  async deleteConflict(conflictId: string): Promise<void> {
    await this.deleteByKey(STORES.conflicts, conflictId);
  }

  async getCacheStats(): Promise<{ fileCount: number; totalBytes: number }> {
    const all = await this.listAllFiles(false);
    let fileCount = 0;
    let totalBytes = 0;
    for (const file of all) {
      if (file.cachedLocally) {
        fileCount += 1;
        totalBytes += file.size;
      }
    }
    return { fileCount, totalBytes };
  }

  async clearAll(): Promise<void> {
    const db = await this.getDb();
    const storeNames = Object.values(STORES);
    const tx = db.transaction(storeNames, 'readwrite');
    for (const storeName of storeNames) {
      tx.objectStore(storeName).clear();
    }
    await transactionDone(tx);
  }
}
