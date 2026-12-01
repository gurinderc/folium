import { describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '../src/core/models';
import {
  DriveApiError,
  GoogleDriveProvider,
  initializeDriveWorkspace,
} from '../src/storage/drive-provider';
import type { AuthenticationProvider } from '../src/storage/providers';

function createStubAuth(token: string | null): AuthenticationProvider {
  const session: AuthSession = {
    authenticated: token !== null,
    provider: 'google',
    email: token ? 'palm@example.com' : null,
    displayName: token ? 'Palm' : null,
    expiresAt: null,
  };
  return {
    getSession: () => session,
    getAccessToken: async () => token,
    beginLogin: async () => session,
    handleRedirectCallback: async () => session,
    logout: async () => {},
    revokeAccess: async () => {},
    subscribe: () => () => {},
  };
}

describe('GoogleDriveProvider', () => {
  it('rejects requests when not authenticated', async () => {
    const drive = new GoogleDriveProvider(createStubAuth(null));
    await expect(drive.listFolders(null)).rejects.toThrow(DriveApiError);
  });

  it('initialises MyNotes root folder and Notes/Images subfolders when missing (FR-002)', async () => {
    const created: Array<{ name: string; parents?: string[] }> = [];
    let nextId = 1;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string; parents?: string[] };
        created.push(body);
        const id = `folder-${nextId++}`;
        return new Response(
          JSON.stringify({
            id,
            name: body.name,
            mimeType: 'application/vnd.google-apps.folder',
            parents: body.parents,
          }),
          { status: 200 },
        );
      }
      expect(new URL(url).searchParams.get('q')).toContain('trashed = false');
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    });

    const drive = new GoogleDriveProvider(createStubAuth('token-123'), fetchMock);
    const result = await initializeDriveWorkspace(drive, 'MyNotes', true);

    expect(result.rootFolder.name).toBe('MyNotes');
    expect(result.notesFolder?.name).toBe('Notes');
    expect(result.imagesFolder?.name).toBe('Images');
    expect(created).toEqual([
      { name: 'MyNotes', mimeType: 'application/vnd.google-apps.folder' },
      {
        name: 'Notes',
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['folder-1'],
      },
      {
        name: 'Images',
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['folder-1'],
      },
    ]);
  });

  it('creates, updates, downloads, and trashes standard Markdown files via multipart upload (AT-003, AT-004, AT-015)', async () => {
    const requests: Array<{ url: string; method: string; bodyText: string }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      let bodyText = '';
      if (init?.body instanceof Uint8Array) {
        bodyText = new TextDecoder().decode(init.body);
      } else if (typeof init?.body === 'string') {
        bodyText = init.body;
      }
      requests.push({ url, method, bodyText });

      if (url.includes('/upload/drive/v3/files') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'drive-md-1',
            name: 'Thailand.md',
            mimeType: 'text/markdown',
            parents: ['folder-notes'],
            headRevisionId: 'rev-1',
            modifiedTime: '2026-12-01T12:00:00Z',
            size: '18',
          }),
          { status: 200 },
        );
      }

      if (url.includes('/upload/drive/v3/files/drive-md-1') && method === 'PATCH') {
        return new Response(
          JSON.stringify({
            id: 'drive-md-1',
            name: 'Thailand.md',
            mimeType: 'text/markdown',
            parents: ['folder-notes'],
            headRevisionId: 'rev-2',
            modifiedTime: '2026-12-01T12:05:00Z',
            size: '25',
          }),
          { status: 200 },
        );
      }

      if (url.includes('alt=media')) {
        return new Response(new TextEncoder().encode('# Updated'), { status: 200 });
      }

      if (url.includes('/files/drive-md-1') && method === 'PATCH') {
        return new Response(JSON.stringify({ id: 'drive-md-1', trashed: true }), {
          status: 200,
        });
      }

      return new Response('{}', { status: 404 });
    });

    const drive = new GoogleDriveProvider(createStubAuth('token-123'), fetchMock);

    const created = await drive.createFile({
      name: 'Thailand.md',
      mimeType: 'text/markdown',
      parentDriveId: 'folder-notes',
      content: new TextEncoder().encode('# Koh Samui\nRelax'),
    });
    expect(created.driveFileId).toBe('drive-md-1');
    expect(created.revisionId).toBe('rev-1');
    expect(requests[0].bodyText).toContain('Thailand.md');
    expect(requests[0].bodyText).toContain('# Koh Samui');

    const updated = await drive.updateFile({
      driveFileId: 'drive-md-1',
      mimeType: 'text/markdown',
      content: new TextEncoder().encode('# Updated'),
    });
    expect(updated.revisionId).toBe('rev-2');

    const downloaded = await drive.downloadFile('drive-md-1');
    expect(new TextDecoder().decode(downloaded)).toBe('# Updated');

    await drive.deleteFile('drive-md-1');
    expect(requests[requests.length - 1].bodyText).toBe(JSON.stringify({ trashed: true }));
  });
});
