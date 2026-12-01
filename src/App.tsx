import { useEffect, useMemo, useState } from 'react';
import { AuthScreen } from './auth/AuthScreen';
import { GoogleAuthProvider } from './auth/google-auth-provider';
import type { AuthSession, DriveFolderRef, FileMetadata } from './core/models';
import { NoteEditor } from './editor/NoteEditor';
import { DriveFolderSetup } from './library/DriveFolderSetup';
import { LibraryView } from './library/LibraryView';
import { GoogleDriveProvider } from './storage/drive-provider';
import { IndexedDbLocalProvider } from './storage/indexeddb-local-provider';
import { MemoryLocalProvider } from './storage/memory-local-provider';
import { ROOT_FOLDER_ID, StorageProvider } from './storage/providers';
import { LocalFirstStorageService } from './storage/storage-service';

type Screen = 'library' | 'settings';

export interface AppProps {
  storageProvider?: StorageProvider;
}

function createDefaultStorage(): StorageProvider {
  const local =
    typeof indexedDB !== 'undefined'
      ? new IndexedDbLocalProvider()
      : new MemoryLocalProvider();
  return new LocalFirstStorageService(local);
}

export function App({ storageProvider }: AppProps) {
  const [screen, setScreen] = useState<Screen>('library');
  const [localOnlyMode, setLocalOnlyMode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [selectedDriveFolder, setSelectedDriveFolder] = useState<DriveFolderRef | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [currentFolderId, setCurrentFolderId] = useState<string>(ROOT_FOLDER_ID);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [libraryRefreshToken, setLibraryRefreshToken] = useState(0);

  const storage = useMemo(
    () => storageProvider ?? createDefaultStorage(),
    [storageProvider],
  );

  const authProvider = useMemo(() => {
    const clientId =
      (import.meta.env?.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '';
    const redirectUri =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost:1420';
    return new GoogleAuthProvider({ clientId, redirectUri });
  }, []);

  const driveProvider = useMemo(
    () => new GoogleDriveProvider(authProvider),
    [authProvider],
  );

  const [session, setSession] = useState<AuthSession>(() => authProvider.getSession());

  useEffect(() => {
    let active = true;
    storage.initialize().then(() => {
      if (active) setStorageReady(true);
    });
    return () => {
      active = false;
    };
  }, [storage]);

  useEffect(() => {
    const unsubscribe = authProvider.subscribe(setSession);

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.has('code') || params.has('error')) {
        authProvider
          .handleRedirectCallback(window.location.href)
          .then(() => {
            window.history.replaceState({}, document.title, window.location.pathname);
          })
          .catch((err) => {
            setAuthError(err instanceof Error ? err.message : 'Google authentication failed.');
          });
      }
    }

    return unsubscribe;
  }, [authProvider]);

  const isUnlocked = session.authenticated || localOnlyMode;

  const handleLogout = async () => {
    await authProvider.logout();
    setSelectedDriveFolder(null);
    setLocalOnlyMode(false);
    setScreen('library');
  };

  const handleRevoke = async () => {
    await authProvider.revokeAccess();
    setSelectedDriveFolder(null);
    setLocalOnlyMode(false);
    setScreen('library');
  };

  const handleOpenFile = (file: FileMetadata) => {
    setSelectedFileId(file.id);
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand" aria-label="Folium">
          <span aria-hidden="true">🌿</span>
          <span>Folium</span>
        </div>

        {isUnlocked && (
          <nav className="app-nav" aria-label="Primary navigation">
            <span
              className={`status-pill ${
                session.authenticated ? 'status-pill--synced' : 'status-pill--pending'
              }`}
            >
              {session.authenticated
                ? session.email ?? 'Google connected'
                : 'Local-only mode'}
            </span>
            <button
              type="button"
              className={`btn ${screen === 'library' ? 'btn-primary' : ''}`}
              onClick={() => setScreen('library')}
            >
              Library
            </button>
            <button
              type="button"
              className={`btn ${screen === 'settings' ? 'btn-primary' : ''}`}
              onClick={() => setScreen('settings')}
            >
              Settings
            </button>
          </nav>
        )}
      </header>

      <main className="app-main">
        {!isUnlocked ? (
          <AuthScreen
            authProvider={authProvider}
            onContinueLocalOnly={() => setLocalOnlyMode(true)}
            errorMessage={authError}
          />
        ) : screen === 'library' ? (
          !storageReady ? (
            <div style={{ padding: '24px', color: 'var(--text-secondary)' }}>
              Initialising local storage...
            </div>
          ) : (
            <div
              className={`workspace-grid ${
                selectedFileId ? 'workspace-grid--editing' : 'workspace-grid--browsing'
              }`}
            >
              <LibraryView
                storage={storage}
                currentFolderId={currentFolderId}
                selectedFileId={selectedFileId}
                refreshToken={libraryRefreshToken}
                onNavigateFolder={(folderId) => {
                  setCurrentFolderId(folderId);
                  setSelectedFileId(null);
                }}
                onOpenFile={handleOpenFile}
                onFileDeleted={(deletedId) => {
                  if (selectedFileId === deletedId) {
                    setSelectedFileId(null);
                  }
                }}
              />

              {selectedFileId ? (
                <NoteEditor
                  storage={storage}
                  fileId={selectedFileId}
                  onBack={() => setSelectedFileId(null)}
                  onDocumentSaved={() => setLibraryRefreshToken((n) => n + 1)}
                />
              ) : (
                <section
                  className="editor-pane"
                  style={{ padding: '28px', color: 'var(--text-secondary)' }}
                >
                  {session.authenticated && !selectedDriveFolder && (
                    <DriveFolderSetup
                      driveProvider={driveProvider}
                      selectedFolder={selectedDriveFolder}
                      onSelectFolder={setSelectedDriveFolder}
                    />
                  )}
                  <p style={{ marginTop: 0 }}>
                    Select a note from the library or create a new <code>.md</code> or{' '}
                    <code>.txt</code> document to start writing.
                  </p>
                </section>
              )}
            </div>
          )
        ) : (
          <section style={{ padding: '24px', maxWidth: '720px', width: '100%' }}>
            <h1 style={{ marginTop: 0, fontSize: '20px' }}>Settings</h1>
            {session.authenticated && (
              <DriveFolderSetup
                driveProvider={driveProvider}
                selectedFolder={selectedDriveFolder}
                onSelectFolder={setSelectedDriveFolder}
              />
            )}
            <div
              style={{
                padding: '16px',
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                marginBottom: '16px',
              }}
            >
              <h2 style={{ marginTop: 0, fontSize: '16px' }}>Google Account</h2>
              {session.authenticated ? (
                <>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>
                    Signed in as <strong>{session.email ?? 'Google user'}</strong>
                  </p>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button type="button" className="btn" onClick={handleLogout}>
                      Logout
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={handleRevoke}
                    >
                      Revoke Access
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>
                    Currently running in Local-Only mode without Google Drive sync.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setLocalOnlyMode(false)}
                  >
                    Connect Google Account
                  </button>
                </>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
