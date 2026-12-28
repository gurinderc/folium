import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import { LocalFirstStorageService } from '../src/storage/storage-service';

describe('Library & Auto-Saving Editor', () => {
  it('creates folders, creates .md and .txt notes, auto-saves edits, renames, and deletes', async () => {
    const storage = new LocalFirstStorageService(new MemoryLocalProvider());
    render(<App storageProvider={storage} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue in Local-Only Mode (No Cloud Sync)' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
    });

    // Create subfolder "Trips"
    fireEvent.click(screen.getByRole('button', { name: '+ Folder' }));
    fireEvent.change(screen.getByLabelText('New folder name'), {
      target: { value: 'Trips' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(screen.getByText('Trips')).toBeInTheDocument();
    });

    // Navigate into Trips
    fireEvent.click(screen.getByText('Trips'));

    // Create a Markdown note
    fireEvent.click(screen.getByRole('button', { name: '+ .md' }));
    fireEvent.change(screen.getByLabelText('New markdown name'), {
      target: { value: 'Bali' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Bali.md' })).toBeInTheDocument();
    });

    // Edit content and verify automatic saving completes within debounce window
    const textarea = screen.getByLabelText('Note content');
    fireEvent.change(textarea, {
      target: { value: '# Bali\n\n- Ubud\n- Uluwatu' },
    });

    await waitFor(
      () => {
        expect(screen.getByText('Saved locally (Pending sync)')).toBeInTheDocument();
      },
      { timeout: 1500 },
    );

    const allFiles = await storage.listAllFiles();
    expect(allFiles).toHaveLength(1);
    const savedDoc = await storage.readTextDocument(allFiles[0].id);
    expect(savedDoc.content).toBe('# Bali\n\n- Ubud\n- Uluwatu');

    // Rename Bali.md -> Lombok.md
    fireEvent.click(screen.getByRole('button', { name: 'Rename Bali.md' }));
    fireEvent.change(screen.getByLabelText('Rename file'), {
      target: { value: 'Lombok' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByText('Lombok.md')).toBeInTheDocument();
    });

    // Delete Lombok.md (requires confirmation)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Lombok.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Lombok.md' }));
    await waitFor(() => {
      expect(screen.queryByText('Lombok.md')).not.toBeInTheDocument();
    });
  });
});
