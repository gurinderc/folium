import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

function sanitizeAccountKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9._-]/g, '_');
}

function createDefaultLocalProvider(accountKey: string): LocalFileProvider {
  return typeof indexedDB !== 'undefined'
    ? new IndexedDbLocalProvider(`folium-local-store-${accountKey}`)
    : new MemoryLocalProvider();
}

function readStoredDriveFolder(accountKey: string): DriveFolderRef | null {
  try {
    const raw = window.localStorage?.getItem(`folium.driveFolder.${accountKey}`);
    return raw ? (JSON.parse(raw) as DriveFolderRef) : null;
  } catch {
    return null;
  }
}

function writeStoredDriveFolder(accountKey: string, folder: DriveFolderRef | null): void {
  try {
    const key = `folium.driveFolder.${accountKey}`;
    if (folder) {
      window.localStorage?.setItem(key, JSON.stringify(folder));
    } else {
      window.localStorage?.removeItem(key);
    }
  } catch {
    // Ignore storage quota / availability errors.
  }
}

export function App({ storageProvider, localProvider }: AppProps) {
  const [screen, setScreen] = useState<Screen>('library');
  const [localOnlyMode, setLocalOnlyMode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [accountActionError, setAccountActionError] = useState<string | null>(null);
  const [confirmLogoutAction, setConfirmLogoutAction] = useState<'logout' | 'revoke' | null>(
    null,
  );
  const [storageReady, setStorageReady] = useState(false);
  const [currentFolderId, setCurrentFolderId] = useState<string>(ROOT_FOLDER_ID);
  const [selectedFile, setSelectedFile] = useState<FileMetadata | null>(null);
  const [lastSavedFileId, setLastSavedFileId] = useState<string | null>(null);
  const [libraryRefreshToken, setLibraryRefreshToken] = useState(0);
  const [syncRefreshToken, setSyncRefreshToken] = useState(0);
  const [assetsRefreshToken, setAssetsRefreshToken] = useState(0);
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

  const authProvider = useMemo(() => {
    const clientId =
      (import.meta.env?.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '';
    const redirectUri =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost:1420';
    return new GoogleAuthProvider({ clientId, redirectUri });
  }, []);

  const [session, setSession] = useState<AuthSession>(() => authProvider.getSession());

  const accountKey = useMemo(() => {
    if (session.authenticated) {
      return `acct-${sanitizeAccountKey(session.email ?? 'google-user')}`;
    }
    return 'local-only';
  }, [session.authenticated, session.email]);

  const [selectedDriveFolder, setSelectedDriveFolderState] = useState<DriveFolderRef | null>(
    () => (session.authenticated ? readStoredDriveFolder(accountKey) : null),
  );

  useEffect(() => {
    if (session.authenticated) {
      setSelectedDriveFolderState(readStoredDriveFolder(accountKey));
    } else {
      setSelectedDriveFolderState(null);
    }
  }, [session.authenticated, accountKey]);

  const setSelectedDriveFolder = useCallback(
    (folder: DriveFolderRef | null) => {
      setSelectedDriveFolderState(folder);
      if (session.authenticated) {
        writeStoredDriveFolder(accountKey, folder);
      }
    },
    [session.authenticated, accountKey],
  );

  const local = useMemo(() => {
    if (localProvider) return localProvider;
    if (storageProvider instanceof LocalFirstStorageService) {
      return storageProvider.getLocalProvider();
    }
    return createDefaultLocalProvider(accountKey);
  }, [localProvider, storageProvider, accountKey]);

  const storage = useMemo(
    () => storageProvider ?? new LocalFirstStorageService(local),
    [storageProvider, local],
  );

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

  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => subscribeOnlineStatus(setOnline), []);

  useEffect(() => {
    let active = true;
    setStorageReady(false);
    setSelectedFile(null);
    setCurrentFolderId(ROOT_FOLDER_ID);

    storage
      .initialize()
      .then(() => cacheManager.recoverInterruptedOperations())
      .then(() => {
        if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
          void navigator.storage.persist().catch(() => {});
        }
        if (active) {
          setStorageReady(true);
          setSyncRefreshToken((n) => n + 1);
        }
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
  }, [refreshSyncIndicators, libraryRefreshToken, syncRefreshToken]);

  const handleSyncNow = useCallback(async () => {
    if (!session.authenticated || !selectedDriveFolder || !online || syncing) return;
    setSyncing(true);
    setSyncError(null);
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    try {
      const report = await syncEngine.syncNow();
      setSyncRefreshToken((n) => n + 1);
      setAssetsRefreshToken((n) => n + 1);
      setLibraryRefreshToken((n) => n + 1);
      await refreshSyncIndicators();

      if (selectedFile) {
        const stillExists = await local.getFileMetadata(selectedFile.id);
        if (!stillExists || stillExists.deleted) {
          setSelectedFile(null);
        }
      }

      if (report.errors > 0) {
        setSyncError(
          `Sync completed with ${report.errors} error${report.errors === 1 ? '' : 's'}. Automatic retry scheduled.`,
        );
        const delay = await syncEngine.getNextRetryDelayMs();
        if (delay !== null) {
          retryTimerRef.current = setTimeout(() => {
            void handleSyncNow();
          }, Math.max(1000, delay));
        }
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Synchronisation failed.');
    } finally {
      setSyncing(false);
    }
  }, [
    session.authenticated,
    selectedDriveFolder,
    online,
    syncing,
    syncEngine,
    refreshSyncIndicators,
    selectedFile,
    local,
  ]);

  // Automatic sync on reconnect, folder selection, or after local edits.
  useEffect(() => {
    if (!storageReady || !session.authenticated || !selectedDriveFolder || !online) {
      return;
    }
    if (autoSyncTimerRef.current) {
      clearTimeout(autoSyncTimerRef.current);
    }
    autoSyncTimerRef.current = setTimeout(() => {
      void handleSyncNow();
    }, pendingCount > 0 ? 1500 : 250);

    return () => {
      if (autoSyncTimerRef.current) {
        clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = null;
      }
    };
  }, [storageReady, session.authenticated, selectedDriveFolder, online, pendingCount]);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (autoSyncTimerRef.current) clearTimeout(autoSyncTimerRef.current);
    };
  }, []);

  const handleResolveConflict = async (
    conflictId: string,
    choice: ConflictResolutionChoice,
  ) => {
    await syncEngine.resolveConflict(conflictId, choice);
    setSyncRefreshToken((n) => n + 1);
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
          .catch((err) => {
            setAuthError(err instanceof Error ? err.message : 'Google authentication failed.');
          })
          .finally(() => {
            window.history.replaceState({}, document.title, window.location.pathname);
          });
      }
    }

    return unsubscribe;
  }, [authProvider]);

  const isUnlocked = session.authenticated || localOnlyMode;

  const executeLogoutOrRevoke = async (clearLocalData: boolean) => {
    setAccountActionError(null);
    const action = confirmLogoutAction;
    setConfirmLogoutAction(null);
    try {
      if (action === 'revoke') {
        await authProvider.revokeAccess();
      } else {
        await authProvider.logout();
      }
    } catch (err) {
      setAccountActionError(
        err instanceof Error ? err.message : 'Failed to revoke Google access.',
      );
    }
    if (clearLocalData) {
      await local.clearAll();
      writeStoredDriveFolder(accountKey, null);
    }
    setSelectedDriveFolderState(null);
    setSelectedFile(null);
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
        {isUnlocked && syncError && (
          <div
            role="alert"
            style={{
              margin: '12px 16px 0',
              padding: '10px 14px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--accent-coral-soft)',
              color: 'var(--accent-hibiscus)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              fontSize: '13px',
            }}
          >
            <span>{syncError}</span>
            <div style={{ display: 'flex', gap: '6px' }}>
              {online && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleSyncNow()}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSyncError(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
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
                syncRefreshToken={syncRefreshToken}
                lastSavedFileId={lastSavedFileId}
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
                onRefreshRequested={() => {
                  setAssetsRefreshToken((n) => n + 1);
                  setLibraryRefreshToken((n) => n + 1);
                }}
              />

              {selectedFile ? (
                <NoteEditor
                  storage={storage}
                  fileId={selectedFile.id}
                  refreshToken={syncRefreshToken}
                  assetsRefreshToken={assetsRefreshToken}
                  insertImageRequest={insertImageRequest}
                  onBack={() => setSelectedFile(null)}
                  onDocumentSaved={(meta) => {
                    setSelectedFile(meta);
                    setLastSavedFileId(meta.id);
                    setLibraryRefreshToken((n) => n + 1);
                  }}
                  onAssetsChanged={() => {
                    setAssetsRefreshToken((n) => n + 1);
                    setLibraryRefreshToken((n) => n + 1);
                  }}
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
              {accountActionError && (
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
                  {accountActionError}
                </p>
              )}
              {session.authenticated ? (
                <>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>
                    Signed in as <strong>{session.email ?? 'Google user'}</strong>
                  </p>
                  {confirmLogoutAction ? (
                    <div
                      style={{
                        padding: '12px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-canvas)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <p style={{ marginTop: 0, fontSize: '13px' }}>
                        {pendingCount > 0
                          ? `Warning: You have ${pendingCount} unsynced change(s). Clearing local data will permanently delete unsynced notes.`
                          : 'Do you want to remove cached local notes from this browser when signing out?'}
                      </p>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void executeLogoutOrRevoke(true)}
                        >
                          {confirmLogoutAction === 'revoke'
                            ? 'Revoke & Clear Local Data'
                            : 'Logout & Clear Local Data'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void executeLogoutOrRevoke(false)}
                        >
                          Keep Local Data
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setConfirmLogoutAction(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setConfirmLogoutAction('logout')}
                      >
                        Logout
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => setConfirmLogoutAction('revoke')}
                      >
                        Revoke Access
                      </button>
                    </div>
                  )}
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
