import { useEffect, useState } from 'react';
import type { DriveFolderRef } from '@core/models';
import type { RemoteDriveProvider } from '@storage/providers';
import { initializeDriveWorkspace } from '@storage/drive-provider';

interface DriveFolderSetupProps {
  driveProvider: RemoteDriveProvider;
  selectedFolder: DriveFolderRef | null;
  onSelectFolder: (folder: DriveFolderRef) => void;
}

export function DriveFolderSetup({
  driveProvider,
  selectedFolder,
  onSelectFolder,
}: DriveFolderSetupProps) {
  const [folders, setFolders] = useState<DriveFolderRef[]>([]);
  const [folderName, setFolderName] = useState('MyNotes');
  const [createSubfolders, setCreateSubfolders] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFolders = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await driveProvider.listFolders(null);
      setFolders(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to list Google Drive folders.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFolders();
  }, [driveProvider]);

  const handleInitialize = async () => {
    if (!folderName.trim()) {
      setError('Enter a folder name.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await initializeDriveWorkspace(
        driveProvider,
        folderName.trim(),
        createSubfolders,
      );
      onSelectFolder(result.rootFolder);
      await loadFolders();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to initialize Drive folder.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        padding: '16px',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
        marginBottom: '16px',
      }}
    >
      <h2 style={{ marginTop: 0, fontSize: '16px' }}>Google Drive Folder</h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: '13px', marginTop: 0 }}>
        Only folders created or opened by Folium are accessible under the{' '}
        <code>drive.file</code> permission.
      </p>

      {selectedFolder && (
        <p style={{ fontSize: '14px' }}>
          Active Drive folder: <strong>{selectedFolder.name}</strong>{' '}
          <span className="status-pill status-pill--synced">Connected</span>
        </p>
      )}

      {error && (
        <p
          role="alert"
          style={{
            padding: '8px 10px',
            background: 'var(--accent-coral-soft)',
            color: 'var(--accent-hibiscus)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '13px',
          }}
        >
          {error}
        </p>
      )}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
        <input
          aria-label="Drive folder name"
          type="text"
          value={folderName}
          onChange={(e) => setFolderName(e.target.value)}
          placeholder="MyNotes"
          style={{
            flex: '1 1 180px',
            padding: '7px 10px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-canvas)',
          }}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={loading}
          onClick={handleInitialize}
        >
          {loading ? 'Working...' : 'Create / Use Folder'}
        </button>
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
        <input
          type="checkbox"
          checked={createSubfolders}
          onChange={(e) => setCreateSubfolders(e.target.checked)}
        />
        Initialise default Notes/ and Images/ subfolders
      </label>

      {folders.length > 0 && (
        <div style={{ marginTop: '12px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '6px' }}>
            Existing app folders:
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className={`btn ${
                  selectedFolder?.id === folder.id ? 'btn-primary' : ''
                }`}
                onClick={() => onSelectFolder(folder)}
              >
                {folder.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
