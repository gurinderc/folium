import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  formatImageMarkdown,
  removeImageReferencesFromMarkdown,
  resolveImageMetadata,
  uploadImageAsset,
} from '../src/core/images';
import { App } from '../src/App';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import { LocalFirstStorageService } from '../src/storage/storage-service';

beforeAll(() => {
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:mock-image-url');
  }
  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = vi.fn();
  }
});

describe('Image asset management & stable references', () => {
  it('uploads images to Images/ folder preserving exact bytes and resolving collisions (AT-005)', async () => {
    const storage = new LocalFirstStorageService(new MemoryLocalProvider());
    await storage.initialize();

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 99]);
    const first = await uploadImageAsset(storage, {
      name: 'palm.png',
      mimeType: 'image/png',
      data: pngBytes,
    });
    const second = await uploadImageAsset(storage, {
      name: 'palm.png',
      mimeType: 'image/png',
      data: pngBytes,
    });

    expect(first.metadata.name).toBe('palm.png');
    expect(second.metadata.name).toBe('palm-2.png');

    const loaded = await storage.readBinaryAsset(first.metadata.id);
    expect(Array.from(loaded.data)).toEqual(Array.from(pngBytes));
  });

  it('keeps image links valid when either the image or note is renamed (AT-012)', async () => {
    const storage = new LocalFirstStorageService(new MemoryLocalProvider());
    await storage.initialize();

    const img = await uploadImageAsset(storage, {
      name: 'sunset.webp',
      mimeType: 'image/webp',
      data: new Uint8Array([82, 73, 70, 70]),
    });

    const refMarkdown = formatImageMarkdown(img.metadata);
    const note = await storage.createTextDocument({
      name: 'Trip',
      kind: 'markdown',
      content: `# Trip\n\n${refMarkdown}`,
    });

    await storage.renameFile(img.metadata.id, 'golden-sunset.webp');
    await storage.renameFile(note.metadata.id, 'Thailand-Trip');

    const allFiles = await storage.listAllFiles();
    const resolved = resolveImageMetadata(allFiles, `folium-img://${img.metadata.id}`);
    expect(resolved?.id).toBe(img.metadata.id);
    expect(resolved?.name).toBe('golden-sunset.webp');

    const byRelative = resolveImageMetadata(allFiles, 'Images/golden-sunset.webp');
    expect(byRelative?.id).toBe(img.metadata.id);
  });

  it('removes image references cleanly from Markdown source', () => {
    const md = '# Title\n![palm](folium-img://img-1)\nKeep this line';
    const cleaned = removeImageReferencesFromMarkdown(md, {
      id: 'img-1',
      name: 'palm.png',
    });
    expect(cleaned).toBe('# Title\nKeep this line');
  });

  it('uploads via ImageGallery, inserts into active note, and opens separate viewer', async () => {
    const storage = new LocalFirstStorageService(new MemoryLocalProvider());
    await storage.initialize();
    await uploadImageAsset(storage, {
      name: 'lagoon.jpg',
      mimeType: 'image/jpeg',
      data: new Uint8Array([255, 216, 255]),
    });

    render(<App storageProvider={storage} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue in Local-Only Mode (No Cloud Sync)' }),
    );
    await screen.findByRole('heading', { name: 'Library' });

    // Create a Markdown note first
    fireEvent.click(screen.getByRole('button', { name: '+ .md' }));
    fireEvent.change(screen.getByLabelText('New markdown name'), {
      target: { value: 'Island' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByRole('heading', { name: 'Island.md' });

    // Switch to Images tab in Library and insert lagoon.jpg into active note
    fireEvent.click(screen.getByRole('tab', { name: 'Images' }));
    const insertBtn = await screen.findByRole('button', { name: 'Insert' });
    fireEvent.click(insertBtn);

    const textarea = screen.getByLabelText('Note content') as HTMLTextAreaElement;
    expect(textarea.value).toContain('![lagoon](Images/lagoon.jpg)');

    // Inserting once should not repeat or duplicate across re-renders
    expect(textarea.value.match(/!\[lagoon\]/g)).toHaveLength(1);

    // Open separate image viewer
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(
      screen.getByRole('dialog', { name: 'Image viewer: lagoon.jpg' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(
      screen.queryByRole('dialog', { name: 'Image viewer: lagoon.jpg' }),
    ).not.toBeInTheDocument();
  });
});
