import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthScreen } from './auth/AuthScreen';
import { GoogleAuthProvider } from './auth/google-auth-provider';
import type {
  AuthSession,
  ConflictCopy,
  DriveFolderRef,
  FileMetadata,
} from './core/models';
import { isBrowserOnline, subscribeOnlineStatus } from './core/network';
import { ConflictResolutionChoice, SyncEngine } from './core/sync/sync-engine';
import { NoteEditor } from './editor/NoteEditor';
import { DriveFolderSetup } from './library/DriveFolderSetup';
import { LibraryView } from './library/LibraryView';
import { CacheManager } from './storage/cache-manager';
import { GoogleDriveProvider } from './storage/drive-provider';
import { IndexedDbLocalProvider } from './storage/indexeddb-local-provider';
import { MemoryLocalProvider } from './storage/memory-local-provider';
import { LocalFileProvider, ROOT_FOLDER_ID, StorageProvider } from './storage/providers';
import { LocalFirstStorageService } from './storage/storage-service';
import { ConflictResolver } from './sync/ConflictResolver';

type Screen = 'library' | 'settings';

export interface AppProps {
  storageProvider?: StorageProvider;
  localProvider?: LocalFileProvider;
}

function createDefaultLocalProvider(): LocalFileProvider {
  return typeof indexedDB !== 'undefined'
    ? new IndexedDbLocalProvider()
    : new MemoryLocalProvider();
}

export function App({ storageProvider, localProvider }: AppProps) {
  const [screen, setScreen] = useState<Screen>('library');
  const [localOnlyMode, setLocalOnlyMode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [selectedDriveFolder, setSelectedDriveFolder] = useState<DriveFolderRef | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [currentFolderId, setCurrentFolderId] = useState<string>(ROOT_FOLDER_ID);
  const [selectedFile, setSelectedFile] = useState<FileMetadata | null>(null);
  const [libraryRefreshToken, setLibraryRefreshToken] = useState(0);
  const [online, setOnline] = useState<boolean>(() => isBrowserOnline());
  const [pendingCount, setPendingCount] = useState(0);
  const [conflicts, setConflicts] = useState<ConflictCopy[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [insertImageRequest, setInsertImageRequest] = useState<{
    image: FileMetadata;
    seq: number;
  } | null>(null);
  const [viewerImage, setViewerImage] = useState<{
    title: string;
    url: string;
    revokeOnClose: boolean;
  } | null>(null);

  const local = useMemo(() => {
    if (localProvider) return localProvider;
    if (storageProvider instanceof LocalFirstStorageService) {
      return storageProvider.getLocalProvider();
    }
    return createDefaultLocalProvider();
  }, [localProvider, storageProvider]);

  const storage = useMemo(
    () => storageProvider ?? new LocalFirstStorageService(local),
    [storageProvider, local],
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

  const cacheManager = useMemo(
    () => new CacheManager(local, driveProvider),
    [local, driveProvider],
  );

  const syncEngine = useMemo(
    () =>
      new SyncEngine({
        local,
        drive: driveProvider,
        getRootDriveFolderId: () => selectedDriveFolder?.id ?? null,
        isOnlineFn: () => online,
      }),
    [local, driveProvider, selectedDriveFolder, online],
  );

  const [session, setSession] = useState<AuthSession>(() => authProvider.getSession());

  useEffect(() => subscribeOnlineStatus(setOnline), []);

  useEffect(() => {
    let active = true;
    storage
      .initialize()
      .then(() => cacheManager.recoverInterruptedOperations())
      .then(() => {
        if (active) setStorageReady(true);
      });
    return () => {
      active = false;
    };
  }, [storage, cacheManager]);

  const refreshSyncIndicators = useCallback(async () => {
    if (!storageReady) return;
    const [ops, conflictList] = await Promise.all([
      local.listPendingOperations(),
      local.listConflicts(),
    ]);
    setPendingCount(ops.length);
    setConflicts(conflictList);
  }, [local, storageReady]);

  useEffect(() => {
    void refreshSyncIndicators();
  }, [refreshSyncIndicators, libraryRefreshToken]);

  const handleSyncNow = useCallback(async () => {
    if (!session.authenticated || !selectedDriveFolder || !online || syncing) return;
    setSyncing(true);
    try {
      await syncEngine.syncNow();
      setLibraryRefreshToken((n) => n + 1);
      await refreshSyncIndicators();
    } finally {
      setSyncing(false);
    }
  }, [session.authenticated, selectedDriveFolder, online, syncing, syncEngine, refreshSyncIndicators]);

  const handleResolveConflict = async (
    conflictId: string,
    choice: ConflictResolutionChoice,
  ) => {
    await syncEngine.resolveConflict(conflictId, choice);
    setLibraryRefreshToken((n) => n + 1);
    await refreshSyncIndicators();
  };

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

  const closeViewer = () => {
    if (viewerImage?.revokeOnClose) {
      URL.revokeObjectURL(viewerImage.url);
    }
    setViewerImage(null);
  };

  const handleOpenFile = async (file: FileMetadata) => {
    if (file.kind === 'image') {
      try {
        const asset = await storage.readBinaryAsset(file.id);
        const url = URL.createObjectURL(
          new Blob([asset.data as unknown as BlobPart], { type: file.mimeType }),
        );
        setViewerImage({ title: file.name, url, revokeOnClose: true });
      } catch {
        // Not cached locally.
      }
      return;
    }
    setSelectedFile(file);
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
            {!online && (
              <span className="status-pill status-pill--pending">Offline</span>
            )}
            {pendingCount > 0 && (
              <span className="status-pill status-pill--pending">
                {pendingCount} pending sync
              </span>
            )}
            {conflicts.length > 0 && (
              <span className="status-pill status-pill--conflict">
                {conflicts.length} conflict{conflicts.length === 1 ? '' : 's'}
              </span>
            )}
            {session.authenticated && selectedDriveFolder && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={!online || syncing}
                onClick={() => void handleSyncNow()}
              >
                {syncing ? 'Syncing...' : 'Sync Now'}
              </button>
            )}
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

      <main className="app-main" style={{ flexDirection: 'column' }}>
        {isUnlocked && conflicts.length > 0 && (
          <ConflictResolver conflicts={conflicts} onResolve={handleResolveConflict} />
        )}
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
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
                selectedFile ? 'workspace-grid--editing' : 'workspace-grid--browsing'
              }`}
            >
              <LibraryView
                storage={storage}
                currentFolderId={currentFolderId}
                selectedFileId={selectedFile?.id ?? null}
                canInsertImageIntoNote={selectedFile?.kind === 'markdown'}
                refreshToken={libraryRefreshToken}
                onNavigateFolder={(folderId) => {
                  setCurrentFolderId(folderId);
                  setSelectedFile(null);
                }}
                onOpenFile={(file) => void handleOpenFile(file)}
                onFileDeleted={(deletedId) => {
                  if (selectedFile?.id === deletedId) {
                    setSelectedFile(null);
                  }
                }}
                onInsertImage={(image) =>
                  setInsertImageRequest((prev) => ({
                    image,
                    seq: (prev?.seq ?? 0) + 1,
                  }))
                }
                onOpenImageModal={(image, url) =>
                  setViewerImage({ title: image.name, url, revokeOnClose: false })
                }
                onRefreshRequested={() => setLibraryRefreshToken((n) => n + 1)}
              />

              {selectedFile ? (
                <NoteEditor
                  storage={storage}
                  fileId={selectedFile.id}
                  refreshToken={libraryRefreshToken}
                  insertImageRequest={insertImageRequest}
                  onBack={() => setSelectedFile(null)}
                  onDocumentSaved={(meta) => {
                    setSelectedFile(meta);
                    setLibraryRefreshToken((n) => n + 1);
                  }}
                  onAssetsChanged={() => setLibraryRefreshToken((n) => n + 1)}
                  onOpenImage={(src, alt) =>
                    setViewerImage({ title: alt || 'Image', url: src, revokeOnClose: false })
                  }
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
        </div>
      </main>

      {viewerImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Image viewer: ${viewerImage.title}`}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(22, 46, 37, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            zIndex: 50,
          }}
        >
          <div
            style={{
              background: 'var(--bg-surface)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-subtle)',
              maxWidth: '90vw',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '10px 14px',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-sidebar)',
              }}
            >
              <strong>{viewerImage.title}</strong>
              <button type="button" className="btn btn-sm" onClick={closeViewer}>
                Close
              </button>
            </div>
            <div style={{ padding: '16px', overflow: 'auto', textAlign: 'center' }}>
              <img
                src={viewerImage.url}
                alt={viewerImage.title}
                style={{ maxWidth: '100%', maxHeight: '72vh' }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
