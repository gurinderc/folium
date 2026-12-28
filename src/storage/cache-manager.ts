import { resolveImageMetadata } from '@core/images';
import type { FileMetadata, OfflineStrategy } from '@core/models';
import { InlineNode, parseMarkdown } from '@editor/markdown-parser';
import type { LocalFileProvider, RemoteDriveProvider } from './providers';

function collectImageSources(markdownSource: string): string[] {
  const blocks = parseMarkdown(markdownSource);
  const sources: string[] = [];

  const walkInline = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      if (node.type === 'image') {
        sources.push(node.src);
      } else if (node.type === 'bold' || node.type === 'italic') {
        walkInline(node.children);
      }
    }
  };

  for (const block of blocks) {
    if (block.type === 'heading' || block.type === 'paragraph' || block.type === 'blockquote') {
      walkInline(block.children);
    } else if (block.type === 'bullet-list' || block.type === 'ordered-list') {
      for (const item of block.items) walkInline(item);
    } else if (block.type === 'checklist') {
      for (const item of block.items) walkInline(item.children);
    }
  }

  return sources;
}

export interface CacheSummary {
  strategy: OfflineStrategy;
  cachedFiles: number;
  cachedBytes: number;
  pinnedFiles: number;
  pendingOperations: number;
}

export class CacheManager {
  private strategy: OfflineStrategy = 'on-demand';

  constructor(
    private readonly local: LocalFileProvider,
    private readonly drive?: RemoteDriveProvider,
  ) {}

  getStrategy(): OfflineStrategy {
    return this.strategy;
  }

  setStrategy(strategy: OfflineStrategy): void {
    this.strategy = strategy;
  }

  async recoverInterruptedOperations(): Promise<number> {
    let recovered = 0;
    const files = await this.local.listAllFiles(true);
    const pendingOps = await this.local.listPendingOperations();
    const pendingByEntity = new Set(pendingOps.map((op) => op.entityId));

    for (const file of files) {
      if (file.syncStatus === 'UPLOADING') {
        await this.local.saveFileMetadata({ ...file, syncStatus: 'PENDING_UPLOAD' });
        if (!pendingByEntity.has(file.id)) {
          await this.local.enqueuePendingOperation({
            id: `recover-${file.id}-${Date.now()}`,
            entityType: 'file',
            entityId: file.id,
            opType: file.deleted ? 'DELETE' : file.driveFileId ? 'UPDATE' : 'CREATE',
            createdAt: new Date().toISOString(),
            attempts: 0,
            lastError: 'Recovered after unexpected termination',
            nextRetryAt: null,
          });
        }
        recovered += 1;
      } else if (file.syncStatus === 'DOWNLOADING') {
        await this.local.saveFileMetadata({ ...file, syncStatus: 'PENDING_DOWNLOAD' });
        recovered += 1;
      }
    }

    const folders = await this.local.listAllFolders(true);
    for (const folder of folders) {
      if (folder.syncStatus === 'UPLOADING') {
        await this.local.saveFolder({ ...folder, syncStatus: 'PENDING_UPLOAD' });
        recovered += 1;
      } else if (folder.syncStatus === 'DOWNLOADING') {
        await this.local.saveFolder({ ...folder, syncStatus: 'PENDING_DOWNLOAD' });
        recovered += 1;
      }
    }

    return recovered;
  }

  async ensureCached(fileId: string): Promise<FileMetadata | null> {
    const meta = await this.local.getFileMetadata(fileId);
    if (!meta || meta.deleted) return null;

    if (!meta.cachedLocally && meta.driveFileId && this.drive) {
      await this.local.saveFileMetadata({ ...meta, syncStatus: 'DOWNLOADING' });
      try {
        const bytes = await this.drive.downloadFile(meta.driveFileId);
        if (meta.kind === 'image') {
          await this.local.writeBinaryContent(meta.id, bytes);
        } else {
          await this.local.writeTextContent(meta.id, new TextDecoder().decode(bytes));
        }
        const updated: FileMetadata = {
          ...meta,
          cachedLocally: true,
          size: bytes.byteLength,
          syncStatus: 'SYNCED',
        };
        await this.local.saveFileMetadata(updated);
      } catch (err) {
        await this.local.saveFileMetadata({ ...meta, syncStatus: 'ERROR' });
        throw err;
      }
    }

    const refreshed = await this.local.getFileMetadata(fileId);
    if (refreshed && refreshed.kind === 'markdown') {
      await this.cacheReferencedImages(refreshed.id, refreshed.offlinePinned);
    }
    return refreshed;
  }

  async cacheReferencedImages(markdownFileId: string, pinImages = false): Promise<string[]> {
    const content = await this.local.readTextContent(markdownFileId);
    if (!content) return [];

    const sources = collectImageSources(content);
    if (sources.length === 0) return [];

    const allFiles = await this.local.listAllFiles(false);
    const cachedIds: string[] = [];

    for (const src of sources) {
      const imgMeta = resolveImageMetadata(allFiles, src);
      if (!imgMeta) continue;
      if (pinImages && !imgMeta.offlinePinned) {
        await this.local.saveFileMetadata({ ...imgMeta, offlinePinned: true });
      }
      if (!imgMeta.cachedLocally && imgMeta.driveFileId && this.drive) {
        const bytes = await this.drive.downloadFile(imgMeta.driveFileId);
        await this.local.writeBinaryContent(imgMeta.id, bytes);
        await this.local.saveFileMetadata({
          ...imgMeta,
          offlinePinned: pinImages || imgMeta.offlinePinned,
          cachedLocally: true,
          size: bytes.byteLength,
          syncStatus: 'SYNCED',
        });
      }
      cachedIds.push(imgMeta.id);
    }

    return cachedIds;
  }

  async setFileOfflineAvailable(fileId: string, available: boolean): Promise<void> {
    const meta = await this.local.getFileMetadata(fileId);
    if (!meta || meta.deleted) return;

    await this.local.saveFileMetadata({ ...meta, offlinePinned: available });
    if (available) {
      await this.ensureCached(fileId);
      if (meta.kind === 'markdown') {
        await this.cacheReferencedImages(fileId, true);
      }
    }
  }

  async setFolderOfflineAvailable(folderId: string, available: boolean): Promise<void> {
    const folder = await this.local.getFolder(folderId);
    if (!folder || folder.deleted) return;

    await this.local.saveFolder({ ...folder, offlinePinned: available });

    const files = await this.local.listFiles(folderId, false);
    for (const file of files) {
      await this.setFileOfflineAvailable(file.id, available);
    }

    const subFolders = await this.local.listFolders(folderId, false);
    for (const sub of subFolders) {
      await this.setFolderOfflineAvailable(sub.id, available);
    }
  }

  /**
   * Clears cached payloads only for synced, non-pinned files that already have a Drive backup.
   * Never removes unsynced local modifications or pinned offline files (Section 6.3 & 7.1).
   */
  async clearEvictableCache(): Promise<number> {
    const files = await this.local.listAllFiles(false);
    let evicted = 0;

    for (const file of files) {
      const canEvict =
        file.cachedLocally &&
        !file.offlinePinned &&
        file.driveFileId !== null &&
        file.syncStatus === 'SYNCED';

      if (canEvict) {
        await this.local.evictCachedContent?.(file.id);
        await this.local.saveFileMetadata({ ...file, cachedLocally: false });
        evicted += 1;
      }
    }

    return evicted;
  }

  async getSummary(): Promise<CacheSummary> {
    const [stats, allFiles, pending] = await Promise.all([
      this.local.getCacheStats(),
      this.local.listAllFiles(false),
      this.local.listPendingOperations(),
    ]);

    return {
      strategy: this.strategy,
      cachedFiles: stats.fileCount,
      cachedBytes: stats.totalBytes,
      pinnedFiles: allFiles.filter((f) => f.offlinePinned).length,
      pendingOperations: pending.length,
    };
  }
}
