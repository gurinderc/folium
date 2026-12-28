import type {
  ConflictCopy,
  FileMetadata,
  FolderEntry,
  PendingOperation,
} from '@core/models';
import type { LocalFileProvider } from './providers';

export class MemoryLocalProvider implements LocalFileProvider {
  private folders = new Map<string, FolderEntry>();
  private files = new Map<string, FileMetadata>();
  private texts = new Map<string, string>();
  private binaries = new Map<string, Uint8Array>();
  private pending = new Map<string, PendingOperation>();
  private conflicts = new Map<string, ConflictCopy>();

  async initialize(): Promise<void> {
    // No-op for in-memory store.
  }

  async getFolder(folderId: string): Promise<FolderEntry | null> {
    const folder = this.folders.get(folderId);
    return folder ? { ...folder } : null;
  }

  async listFolders(parentId: string, includeDeleted = false): Promise<FolderEntry[]> {
    return Array.from(this.folders.values())
      .filter((f) => f.parentId === parentId && (includeDeleted || !f.deleted))
      .map((f) => ({ ...f }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listAllFolders(includeDeleted = false): Promise<FolderEntry[]> {
    return Array.from(this.folders.values())
      .filter((f) => includeDeleted || !f.deleted)
      .map((f) => ({ ...f }));
  }

  async saveFolder(folder: FolderEntry): Promise<void> {
    this.folders.set(folder.id, { ...folder });
  }

  async deleteFolderPermanently(folderId: string): Promise<void> {
    this.folders.delete(folderId);
  }

  async getFileMetadata(fileId: string): Promise<FileMetadata | null> {
    const file = this.files.get(fileId);
    return file ? { ...file } : null;
  }

  async listFiles(parentId: string, includeDeleted = false): Promise<FileMetadata[]> {
    return Array.from(this.files.values())
      .filter((f) => f.parentId === parentId && (includeDeleted || !f.deleted))
      .map((f) => ({ ...f }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listAllFiles(includeDeleted = false): Promise<FileMetadata[]> {
    return Array.from(this.files.values())
      .filter((f) => includeDeleted || !f.deleted)
      .map((f) => ({ ...f }));
  }

  async saveFileMetadata(metadata: FileMetadata): Promise<void> {
    this.files.set(metadata.id, { ...metadata });
  }

  async deleteFilePermanently(fileId: string): Promise<void> {
    this.files.delete(fileId);
    this.texts.delete(fileId);
    this.binaries.delete(fileId);
  }

  async readTextContent(fileId: string): Promise<string | null> {
    return this.texts.has(fileId) ? this.texts.get(fileId)! : null;
  }

  async writeTextContent(fileId: string, content: string): Promise<void> {
    this.texts.set(fileId, content);
  }

  async readBinaryContent(fileId: string): Promise<Uint8Array | null> {
    const data = this.binaries.get(fileId);
    return data ? new Uint8Array(data) : null;
  }

  async writeBinaryContent(fileId: string, data: Uint8Array): Promise<void> {
    this.binaries.set(fileId, new Uint8Array(data));
  }

  async evictCachedContent(fileId: string): Promise<void> {
    this.texts.delete(fileId);
    this.binaries.delete(fileId);
  }

  async listPendingOperations(): Promise<PendingOperation[]> {
    return Array.from(this.pending.values())
      .map((op) => ({ ...op }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async enqueuePendingOperation(op: PendingOperation): Promise<void> {
    this.pending.set(op.id, { ...op });
  }

  async removePendingOperation(opId: string): Promise<void> {
    this.pending.delete(opId);
  }

  async clearPendingForEntity(entityId: string): Promise<void> {
    for (const [id, op] of this.pending.entries()) {
      if (op.entityId === entityId) {
        this.pending.delete(id);
      }
    }
  }

  async listConflicts(): Promise<ConflictCopy[]> {
    return Array.from(this.conflicts.values()).map((c) => ({ ...c }));
  }

  async saveConflict(conflict: ConflictCopy): Promise<void> {
    this.conflicts.set(conflict.id, { ...conflict });
  }

  async deleteConflict(conflictId: string): Promise<void> {
    this.conflicts.delete(conflictId);
  }

  async getCacheStats(): Promise<{ fileCount: number; totalBytes: number }> {
    let fileCount = 0;
    let totalBytes = 0;
    for (const file of this.files.values()) {
      if (!file.deleted && file.cachedLocally) {
        fileCount += 1;
        totalBytes += file.size;
      }
    }
    return { fileCount, totalBytes };
  }

  async clearAll(): Promise<void> {
    this.folders.clear();
    this.files.clear();
    this.texts.clear();
    this.binaries.clear();
    this.pending.clear();
    this.conflicts.clear();
  }
}
