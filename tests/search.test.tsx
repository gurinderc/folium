import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';
import { SearchIndex } from '../src/core/search/search-index';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import { LocalFirstStorageService } from '../src/storage/storage-service';

describe('SearchIndex', () => {
  let local: MemoryLocalProvider;
  let storage: LocalFirstStorageService;

  beforeEach(async () => {
    local = new MemoryLocalProvider();
    storage = new LocalFirstStorageService(local);
    await storage.initialize();
  });

  it('searches titles and contents, filters by type and folder, and rebuilds from local files (AT-014)', async () => {
    const trips = await storage.createFolder('Trips');
    await storage.createTextDocument({
      name: 'Thailand',
      kind: 'markdown',
      parentId: trips.id,
      content: 'Visit Krabi lagoons and mango markets.',
    });
    await storage.createTextDocument({
      name: 'Groceries',
      kind: 'text',
      content: 'Buy fresh mango and coconut water.',
    });

    const index = new SearchIndex();
    const count = await index.rebuildFromLocal(local);
    expect(count).toBe(2);

    const mangoHits = index.search({ query: 'mango' });
    expect(mangoHits.map((r) => r.metadata.name).sort()).toEqual([
      'Groceries.txt',
      'Thailand.md',
    ]);

    const mdOnly = index.search({ query: 'mango', kind: 'markdown' });
    expect(mdOnly.map((r) => r.metadata.name)).toEqual(['Thailand.md']);

    const folderFiltered = index.search({ query: 'mango', folderId: trips.id });
    expect(folderFiltered.map((r) => r.metadata.name)).toEqual(['Thailand.md']);

    // Clear and rebuild from local files
    index.clear();
    expect(index.size).toBe(0);
    await index.rebuildFromLocal(local);
    expect(index.size).toBe(2);
  });

  it('searches 5,000 indexed notes under 500 ms (Section 12 target)', () => {
    const index = new SearchIndex();
    for (let i = 0; i < 5000; i += 1) {
      index.upsert(
        {
          id: `doc-${i}`,
          driveFileId: null,
          name: `Note-${i}.md`,
          kind: 'markdown',
          mimeType: 'text/markdown',
          parentId: 'root',
          driveParentId: null,
          driveRevisionId: null,
          remoteModifiedTime: null,
          localModifiedTime: new Date(1_700_000_000_000 + i * 1000).toISOString(),
          size: 120,
          syncStatus: 'SYNCED',
          deleted: false,
          offlinePinned: false,
          cachedLocally: true,
        },
        i === 4242
          ? 'Special tropical hibiscus destination note'
          : `Routine note body number ${i} about palm trees.`,
      );
    }

    const start = performance.now();
    const hits = index.search({ query: 'hibiscus' });
    const elapsedMs = performance.now() - start;

    expect(hits).toHaveLength(1);
    expect(hits[0].metadata.name).toBe('Note-4242.md');
    expect(elapsedMs).toBeLessThan(500);
  });

  it('filters and opens notes via Library search UI and Recent tab', async () => {
    await storage.createTextDocument({
      name: 'IslandJournal',
      kind: 'markdown',
      content: 'Kayaking in turquoise water.',
    });
    await storage.createTextDocument({
      name: 'Packing',
      kind: 'text',
      content: 'Sunscreen and sandals.',
    });

    render(<App storageProvider={storage} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue in Local-Only Mode (No Cloud Sync)' }),
    );
    await screen.findByRole('heading', { name: 'Library' });

    fireEvent.change(screen.getByLabelText('Search notes'), {
      target: { value: 'turquoise' },
    });

    await waitFor(() => {
      expect(screen.getByText('IslandJournal.md')).toBeInTheDocument();
      expect(screen.queryByText('Packing.txt')).not.toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Recent' }));
    expect(screen.getByText('Packing.txt')).toBeInTheDocument();
    expect(screen.getByText('IslandJournal.md')).toBeInTheDocument();
  });
});
