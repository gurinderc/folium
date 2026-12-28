import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileKind, FileMetadata, FolderEntry } from '@core/models';
import { SearchIndex } from '@core/search/search-index';
import { ROOT_FOLDER_ID, StorageProvider } from '@storage/providers';
import { LocalFirstStorageService } from '@storage/storage-service';
import { ImageGallery } from './ImageGallery';

interface LibraryViewProps {
  storage: StorageProvider;
  currentFolderId: string;
  selectedFileId: string | null;
  canInsertImageIntoNote: boolean;
  refreshToken: number;
  syncRefreshToken?: number;
  lastSavedFileId?: string | null;
  onNavigateFolder: (folderId: string) => void;
  onOpenFile: (file: FileMetadata) => void;
  onFileDeleted: (fileId: string) => void;
  onInsertImage: (image: FileMetadata) => void;
  onOpenImageModal: (image: FileMetadata, url: string) => void;
  onRefreshRequested: () => void;
}

export function LibraryView({
  storage,
  currentFolderId,
  selectedFileId,
  canInsertImageIntoNote,
  refreshToken,
  syncRefreshToken = 0,
  lastSavedFileId = null,
  onNavigateFolder,
  onOpenFile,
  onFileDeleted,
  onInsertImage,
  onOpenImageModal,
  onRefreshRequested,
}: LibraryViewProps) {
  const [tab, setTab] = useState<'files' | 'images' | 'recent'>('files');
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [files, setFiles] = useState<FileMetadata[]>([]);
  const [allFolders, setAllFolders] = useState<FolderEntry[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<FileKind | 'all'>('all');
  const [folderScope, setFolderScope] = useState<'all' | 'current'>('all');
  const [indexVersion, setIndexVersion] = useState(0);
  const searchIndex = useMemo(() => new SearchIndex(), []);
  const hasBuiltIndexRef = useRef(false);
  const lastSyncTokenRef = useRef(syncRefreshToken);
  const [createKind, setCreateKind] = useState<'markdown' | 'text' | 'folder' | null>(
    null,
  );
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameKind, setRenameKind] = useState<'file' | 'folder' | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{
    id: string;
    kind: 'file' | 'folder';
    name: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    hasBuiltIndexRef.current = false;
  }, [storage]);

  const rebuildFullSearchIndex = useCallback(async () => {
    if (storage instanceof LocalFirstStorageService) {
      await searchIndex.rebuildFromLocal(storage.getLocalProvider());
    } else {
      const allFiles = await storage.listAllFiles();
      searchIndex.clear();
      for (const f of allFiles) {
        let content = '';
        if (f.kind !== 'image') {
          try {
            content = (await storage.readTextDocument(f.id)).content;
          } catch {
            content = '';
          }
        }
        searchIndex.upsert(f, content);
      }
    }
    hasBuiltIndexRef.current = true;
    setIndexVersion((v) => v + 1);
  }, [storage, searchIndex]);

  const loadCurrentFolder = useCallback(async () => {
    setError(null);
    try {
      const [listing, folderList] = await Promise.all([
        storage.listFolder(currentFolderId),
        storage.listAllFolders(),
      ]);
      setFolders(listing.folders);
      setFiles(listing.files);
      setAllFolders(folderList);

      const syncTriggered = syncRefreshToken !== lastSyncTokenRef.current;
      if (!hasBuiltIndexRef.current || syncTriggered) {
        lastSyncTokenRef.current = syncRefreshToken;
        await rebuildFullSearchIndex();
      } else if (lastSavedFileId) {
        const doc = await storage.readTextDocument(lastSavedFileId).catch(() => null);
        if (doc) {
          searchIndex.upsert(doc.metadata, doc.content);
          setIndexVersion((v) => v + 1);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load folder.');
    }
  }, [
    storage,
    currentFolderId,
    searchIndex,
    syncRefreshToken,
    lastSavedFileId,
    rebuildFullSearchIndex,
  ]);

  const isSearching = searchQuery.trim().length > 0 || typeFilter !== 'all';
  const searchResults = useMemo(() => {
    void indexVersion;
    if (!isSearching && tab !== 'recent') return [];
    return searchIndex.search({
      query: searchQuery,
      kind: typeFilter,
      folderId: tab === 'recent' ? 'all' : folderScope === 'current' ? currentFolderId : 'all',
    });
  }, [searchIndex, indexVersion, isSearching, tab, searchQuery, typeFilter, folderScope, currentFolderId]);

  useEffect(() => {
    void loadCurrentFolder();
  }, [loadCurrentFolder, refreshToken]);

  const breadcrumbs = (() => {
    const map = new Map(allFolders.map((f) => [f.id, f]));
    const trail: FolderEntry[] = [];
    let cursor: string | null = currentFolderId;
    let guard = 0;
    while (cursor && guard < 32) {
      const folder = map.get(cursor);
      if (!folder) break;
      trail.unshift(folder);
      cursor = folder.parentId;
      guard += 1;
    }
    return trail;
  })();

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createKind || !newName.trim()) return;
    setError(null);
    try {
      if (createKind === 'folder') {
        await storage.createFolder(newName.trim(), currentFolderId);
      } else {
        const doc = await storage.createTextDocument({
          name: newName.trim(),
          kind: createKind,
          parentId: currentFolderId,
          content: '',
        });
        searchIndex.upsert(doc.metadata, doc.content);
        setIndexVersion((v) => v + 1);
        onOpenFile(doc.metadata);
      }
      setNewName('');
      setCreateKind(null);
      await loadCurrentFolder();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Creation failed.');
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingId || !renameKind || !renameValue.trim()) return;
    setError(null);
    try {
      if (renameKind === 'folder') {
        await storage.renameFolder(renamingId, renameValue.trim());
      } else {
        const renamed = await storage.renameFile(renamingId, renameValue.trim());
        const content =
          renamed.kind === 'image'
            ? ''
            : (await storage.readTextDocument(renamed.id).catch(() => null))?.content ?? '';
        searchIndex.upsert(renamed, content);
        setIndexVersion((v) => v + 1);
      }
      setRenamingId(null);
      setRenameKind(null);
      setRenameValue('');
      await loadCurrentFolder();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed.');
    }
  };

  const handleDeleteFolder = async (folder: FolderEntry) => {
    setError(null);
    try {
      await storage.deleteFolder(folder.id);
      setConfirmDelete(null);
      await rebuildFullSearchIndex();
      await loadCurrentFolder();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleDeleteFile = async (file: FileMetadata) => {
    setError(null);
    try {
      await storage.deleteFile(file.id);
      setConfirmDelete(null);
      searchIndex.remove(file.id);
      setIndexVersion((v) => v + 1);
      onFileDeleted(file.id);
      await loadCurrentFolder();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  return (
    <aside className="library-pane" aria-label="Library">
      <div className="library-toolbar">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '16px' }}>Library</h1>
          <div role="tablist" aria-label="Library sections" style={{ display: 'flex', gap: '4px' }}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'files'}
              className={`btn btn-sm ${tab === 'files' ? 'btn-primary' : ''}`}
              onClick={() => setTab('files')}
            >
              Files
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'images'}
              className={`btn btn-sm ${tab === 'images' ? 'btn-primary' : ''}`}
              onClick={() => setTab('images')}
            >
              Images
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'recent'}
              className={`btn btn-sm ${tab === 'recent' ? 'btn-primary' : ''}`}
              onClick={() => setTab('recent')}
            >
              Recent
            </button>
          </div>
        </div>

        {tab !== 'images' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <input
              aria-label="Search notes"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search titles and contents..."
              style={{
                width: '100%',
                padding: '6px 8px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-surface)',
                fontSize: '13px',
              }}
            />
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <select
                aria-label="Filter by file type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as FileKind | 'all')}
                style={{
                  padding: '4px 6px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface)',
                  fontSize: '12px',
                }}
              >
                <option value="all">All types</option>
                <option value="markdown">Markdown (.md)</option>
                <option value="text">Text (.txt)</option>
                <option value="image">Images</option>
              </select>
              {tab === 'files' && (
                <select
                  aria-label="Filter by folder scope"
                  value={folderScope}
                  onChange={(e) => setFolderScope(e.target.value as 'all' | 'current')}
                  style={{
                    padding: '4px 6px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-surface)',
                    fontSize: '12px',
                  }}
                >
                  <option value="all">All folders</option>
                  <option value="current">Current folder</option>
                </select>
              )}
            </div>
          </div>
        )}

        {tab === 'files' && (
          <>
            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setCreateKind('markdown');
                  setNewName('');
                }}
              >
                + .md
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setCreateKind('text');
                  setNewName('');
                }}
              >
                + .txt
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setCreateKind('folder');
                  setNewName('');
                }}
              >
                + Folder
              </button>
            </div>

            <nav aria-label="Folder path" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
              {breadcrumbs.length === 0 ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onNavigateFolder(ROOT_FOLDER_ID)}
                >
                  MyNotes
                </button>
              ) : (
                breadcrumbs.map((crumb, idx) => (
                  <span
                    key={crumb.id}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                  >
                    {idx > 0 && <span style={{ color: 'var(--text-muted)' }}>/</span>}
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={crumb.id === currentFolderId}
                      onClick={() => onNavigateFolder(crumb.id)}
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))
              )}
            </nav>

            {createKind && (
              <form onSubmit={handleCreateSubmit} style={{ display: 'flex', gap: '6px' }}>
                <input
                  aria-label={`New ${createKind} name`}
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={
                    createKind === 'folder'
                      ? 'Folder name'
                      : createKind === 'markdown'
                        ? 'Note title (.md)'
                        : 'Note title (.txt)'
                  }
                  autoFocus
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '5px 8px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-surface)',
                    fontSize: '13px',
                  }}
                />
                <button type="submit" className="btn btn-primary btn-sm">
                  Create
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setCreateKind(null)}
                >
                  Cancel
                </button>
              </form>
            )}
          </>
        )}

        {error && (
          <p
            role="alert"
            style={{
              margin: 0,
              padding: '6px 8px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--accent-coral-soft)',
              color: 'var(--accent-hibiscus)',
              fontSize: '12px',
            }}
          >
            {error}
          </p>
        )}
      </div>

      {tab === 'images' ? (
        <ImageGallery
          storage={storage}
          refreshToken={refreshToken}
          canInsertIntoActiveNote={canInsertImageIntoNote}
          onInsertImage={onInsertImage}
          onOpenImageModal={onOpenImageModal}
          onImagesChanged={() => {
            onRefreshRequested();
            void loadCurrentFolder();
          }}
        />
      ) : isSearching || tab === 'recent' ? (
        <div className="library-list" aria-label="Search Results">
          {searchResults.length === 0 ? (
            <p style={{ padding: '16px 8px', margin: 0, color: 'var(--text-muted)', fontSize: '13px' }}>
              No matching notes found.
            </p>
          ) : (
            searchResults.map(({ metadata, snippet }) => (
              <div
                key={metadata.id}
                className={`library-item ${
                  selectedFileId === metadata.id ? 'library-item--active' : ''
                }`}
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: '4px' }}
              >
                <button
                  type="button"
                  className="library-item-main"
                  onClick={() => onOpenFile(metadata)}
                >
                  <span className="type-badge">
                    {metadata.kind === 'markdown'
                      ? 'MD'
                      : metadata.kind === 'text'
                        ? 'TXT'
                        : 'IMG'}
                  </span>
                  <span className="library-item-name">{metadata.name}</span>
                </button>
                {snippet && (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', paddingLeft: '2px' }}>
                    {snippet}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="library-list">
          {folders.map((folder) => (
            <div key={folder.id} className="library-item">
              {renamingId === folder.id && renameKind === 'folder' ? (
                <form
                  onSubmit={handleRenameSubmit}
                  style={{ display: 'flex', gap: '4px', width: '100%' }}
                >
                  <input
                    aria-label="Rename folder"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    autoFocus
                    style={{ flex: 1, minWidth: 0, padding: '4px 6px', fontSize: '13px' }}
                  />
                  <button type="submit" className="btn btn-primary btn-sm">
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setRenamingId(null)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="library-item-main"
                    onClick={() => onNavigateFolder(folder.id)}
                  >
                    <span className="type-badge">DIR</span>
                    <span className="library-item-name">{folder.name}</span>
                  </button>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {confirmDelete?.id === folder.id && confirmDelete.kind === 'folder' ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          aria-label={`Confirm delete ${folder.name}`}
                          onClick={() => void handleDeleteFolder(folder)}
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setConfirmDelete(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={`Rename ${folder.name}`}
                          onClick={() => {
                            setRenamingId(folder.id);
                            setRenameKind('folder');
                            setRenameValue(folder.name);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          aria-label={`Delete ${folder.name}`}
                          onClick={() =>
                            setConfirmDelete({
                              id: folder.id,
                              kind: 'folder',
                              name: folder.name,
                            })
                          }
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}

          {files.map((file) => (
            <div
              key={file.id}
              className={`library-item ${
                selectedFileId === file.id ? 'library-item--active' : ''
              }`}
            >
              {renamingId === file.id && renameKind === 'file' ? (
                <form
                  onSubmit={handleRenameSubmit}
                  style={{ display: 'flex', gap: '4px', width: '100%' }}
                >
                  <input
                    aria-label="Rename file"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    autoFocus
                    style={{ flex: 1, minWidth: 0, padding: '4px 6px', fontSize: '13px' }}
                  />
                  <button type="submit" className="btn btn-primary btn-sm">
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setRenamingId(null)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="library-item-main"
                    onClick={() => onOpenFile(file)}
                  >
                    <span className="type-badge">
                      {file.kind === 'markdown'
                        ? 'MD'
                        : file.kind === 'text'
                          ? 'TXT'
                          : 'IMG'}
                    </span>
                    <span className="library-item-name">{file.name}</span>
                  </button>
                  <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                    {confirmDelete?.id === file.id && confirmDelete.kind === 'file' ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          aria-label={`Confirm delete ${file.name}`}
                          onClick={() => void handleDeleteFile(file)}
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setConfirmDelete(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <span
                          className={`status-pill ${
                            file.syncStatus === 'SYNCED'
                              ? 'status-pill--synced'
                              : file.syncStatus === 'CONFLICT' || file.syncStatus === 'ERROR'
                                ? 'status-pill--conflict'
                                : 'status-pill--pending'
                          }`}
                          title={`Sync status: ${file.syncStatus}`}
                        >
                          {file.syncStatus === 'SYNCED' ? 'Synced' : 'Local'}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={`Rename ${file.name}`}
                          onClick={() => {
                            setRenamingId(file.id);
                            setRenameKind('file');
                            setRenameValue(file.name);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          aria-label={`Delete ${file.name}`}
                          onClick={() =>
                            setConfirmDelete({
                              id: file.id,
                              kind: 'file',
                              name: file.name,
                            })
                          }
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}

          {folders.length === 0 && files.length === 0 && (
            <p
              style={{
                padding: '16px 8px',
                margin: 0,
                color: 'var(--text-muted)',
                fontSize: '13px',
              }}
            >
              This folder is empty. Create a .md note, .txt note, or subfolder above.
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
