import type { FileKind, FileMetadata } from '@core/models';
import type { LocalFileProvider } from '@storage/providers';

export interface SearchIndexEntry {
  metadata: FileMetadata;
  nameLower: string;
  content: string;
  contentLower: string;
}

export interface SearchQuery {
  query?: string;
  kind?: FileKind | 'all';
  folderId?: string | 'all';
  limit?: number;
}

export interface SearchResult {
  metadata: FileMetadata;
  matchedIn: 'title' | 'content' | 'recent';
  snippet: string;
}

function buildSnippet(content: string, needleLower: string): string {
  if (!content) return '';
  if (!needleLower) {
    return content.slice(0, 120).replace(/\s+/g, ' ').trim();
  }
  const idx = content.toLowerCase().indexOf(needleLower);
  if (idx === -1) {
    return content.slice(0, 120).replace(/\s+/g, ' ').trim();
  }
  const start = Math.max(0, idx - 32);
  const end = Math.min(content.length, idx + needleLower.length + 64);
  const slice = content.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '...' : ''}${slice}${end < content.length ? '...' : ''}`;
}

export class SearchIndex {
  private entries = new Map<string, SearchIndexEntry>();

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  upsert(metadata: FileMetadata, content = ''): void {
    if (metadata.deleted) {
      this.entries.delete(metadata.id);
      return;
    }
    this.entries.set(metadata.id, {
      metadata,
      nameLower: metadata.name.toLowerCase(),
      content,
      contentLower: content.toLowerCase(),
    });
  }

  remove(fileId: string): void {
    this.entries.delete(fileId);
  }

  async rebuildFromLocal(local: LocalFileProvider): Promise<number> {
    this.entries.clear();
    const files = await local.listAllFiles(false);
    for (const file of files) {
      const content =
        file.kind === 'image' ? '' : (await local.readTextContent(file.id)) ?? '';
      this.upsert(file, content);
    }
    return this.entries.size;
  }

  search(params: SearchQuery = {}): SearchResult[] {
    const rawQuery = (params.query ?? '').trim().toLowerCase();
    const kind = params.kind ?? 'all';
    const folderId = params.folderId ?? 'all';
    const limit = params.limit ?? 100;

    const titleMatches: SearchResult[] = [];
    const contentMatches: SearchResult[] = [];
    const recentItems: SearchResult[] = [];

    for (const entry of this.entries.values()) {
      if (kind !== 'all' && entry.metadata.kind !== kind) continue;
      if (folderId !== 'all' && entry.metadata.parentId !== folderId) continue;

      if (!rawQuery) {
        recentItems.push({
          metadata: entry.metadata,
          matchedIn: 'recent',
          snippet: buildSnippet(entry.content, ''),
        });
        continue;
      }

      if (entry.nameLower.includes(rawQuery)) {
        titleMatches.push({
          metadata: entry.metadata,
          matchedIn: 'title',
          snippet: buildSnippet(entry.content, rawQuery),
        });
      } else if (entry.contentLower.includes(rawQuery)) {
        contentMatches.push({
          metadata: entry.metadata,
          matchedIn: 'content',
          snippet: buildSnippet(entry.content, rawQuery),
        });
      }
    }

    const byRecencyDesc = (a: SearchResult, b: SearchResult) =>
      b.metadata.localModifiedTime.localeCompare(a.metadata.localModifiedTime);

    if (!rawQuery) {
      return recentItems.sort(byRecencyDesc).slice(0, limit);
    }

    titleMatches.sort(byRecencyDesc);
    contentMatches.sort(byRecencyDesc);
    return [...titleMatches, ...contentMatches].slice(0, limit);
  }
}
