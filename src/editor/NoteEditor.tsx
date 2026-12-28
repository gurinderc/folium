import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatImageMarkdown,
  getFolderDepth,
  resolveImageMetadata,
  uploadImageAsset,
} from '@core/images';
import type { FileMetadata } from '@core/models';
import type { StorageProvider } from '@storage/providers';
import { MarkdownPreview } from './MarkdownPreview';
import {
  MarkdownFormatAction,
  applyMarkdownFormat,
  toggleChecklistAtLine,
} from './markdown-parser';

interface NoteEditorProps {
  storage: StorageProvider;
  fileId: string;
  refreshToken?: number;
  assetsRefreshToken?: number;
  insertImageRequest?: { image: FileMetadata; seq: number } | null;
  onBack: () => void;
  onDocumentSaved: (metadata: FileMetadata) => void;
  onAssetsChanged?: () => void;
  onOpenImage?: (src: string, alt: string) => void;
}

type SavePhase = 'loading' | 'saved' | 'dirty' | 'saving' | 'error';
type ViewMode = 'edit' | 'split' | 'read';

export function NoteEditor({
  storage,
  fileId,
  refreshToken = 0,
  assetsRefreshToken = 0,
  insertImageRequest,
  onBack,
  onDocumentSaved,
  onAssetsChanged,
  onOpenImage,
}: NoteEditorProps) {
  const [metadata, setMetadata] = useState<FileMetadata | null>(null);
  const [content, setContent] = useState('');
  const [savePhase, setSavePhase] = useState<SavePhase>('loading');
  const [viewMode, setViewMode] = useState<ViewMode>('edit');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [imageUrlMap, setImageUrlMap] = useState<Record<string, string>>({});

  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const latestContentRef = useRef(content);
  const dirtyRef = useRef(false);
  const activeFileIdRef = useRef(fileId);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const allFilesRef = useRef<FileMetadata[]>([]);
  const folderDepthRef = useRef(0);
  const lastInsertedSeqRef = useRef<number | null>(null);

  const persistNow = useCallback(
    async (targetFileId: string, nextContent: string) => {
      if (!dirtyRef.current) return;
      const savingContent = nextContent;
      if (activeFileIdRef.current === targetFileId) {
        setSavePhase('saving');
        setErrorMessage(null);
      }
      try {
        const updated = await storage.updateTextDocument(targetFileId, savingContent);
        if (activeFileIdRef.current === targetFileId) {
          setMetadata(updated.metadata);
          onDocumentSaved(updated.metadata);
          // Only clear dirty if no newer keystrokes arrived while the save was in flight.
          if (latestContentRef.current === savingContent) {
            dirtyRef.current = false;
            setSavePhase('saved');
          } else {
            dirtyRef.current = true;
            setSavePhase('dirty');
            void persistNow(targetFileId, latestContentRef.current);
          }
        }
      } catch (err) {
        if (activeFileIdRef.current === targetFileId) {
          setSavePhase('error');
          setErrorMessage(err instanceof Error ? err.message : 'Failed to save note.');
        }
      }
    },
    [storage, onDocumentSaved],
  );

  // Load local image object URLs for embedded Markdown previews (only when assets or file change).
  useEffect(() => {
    let active = true;
    const createdUrls: string[] = [];

    async function loadImageUrls() {
      const [files, folders] = await Promise.all([
        storage.listAllFiles(),
        storage.listAllFolders(),
      ]);
      allFilesRef.current = files;
      const currentMeta = files.find((f) => f.id === fileId);
      folderDepthRef.current = getFolderDepth(currentMeta?.parentId, folders);

      const images = files.filter((f) => f.kind === 'image');
      const nextMap: Record<string, string> = {};
      for (const img of images) {
        try {
          const asset = await storage.readBinaryAsset(img.id);
          const url = URL.createObjectURL(
            new Blob([asset.data as unknown as BlobPart], { type: img.mimeType }),
          );
          createdUrls.push(url);
          nextMap[img.id] = url;
        } catch {
          // Image not cached locally yet.
        }
      }
      if (active) {
        setImageUrlMap(nextMap);
      }
    }

    void loadImageUrls();

    return () => {
      active = false;
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [storage, assetsRefreshToken, fileId]);

  useEffect(() => {
    activeFileIdRef.current = fileId;
    dirtyRef.current = false;
    setSavePhase('loading');
    setErrorMessage(null);
    setUndoStack([]);
    setRedoStack([]);

    let cancelled = false;
    Promise.all([storage.readTextDocument(fileId), storage.listAllFolders()])
      .then(([doc, folders]) => {
        if (cancelled) return;
        folderDepthRef.current = getFolderDepth(doc.metadata.parentId, folders);
        setMetadata(doc.metadata);
        setContent(doc.content);
        latestContentRef.current = doc.content;
        if (doc.metadata.kind !== 'markdown') {
          setViewMode('edit');
        }
        setSavePhase('saved');
      })
      .catch((err) => {
        if (cancelled) return;
        setSavePhase('error');
        setErrorMessage(err instanceof Error ? err.message : 'Unable to open note.');
      });

    return () => {
      cancelled = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (dirtyRef.current) {
        const pendingContent = latestContentRef.current;
        dirtyRef.current = false;
        void storage.updateTextDocument(fileId, pendingContent).catch(() => {});
      }
    };
  }, [fileId, storage]);

  // Reload open note when external updates (e.g., sync) arrive, unless user has unsaved edits.
  useEffect(() => {
    if (refreshToken === 0) return;
    let cancelled = false;
    storage
      .readTextDocument(fileId)
      .then((doc) => {
        if (cancelled || activeFileIdRef.current !== fileId) return;
        if (!dirtyRef.current) {
          setMetadata(doc.metadata);
          if (doc.content !== latestContentRef.current) {
            setContent(doc.content);
            latestContentRef.current = doc.content;
          }
          setSavePhase('saved');
        } else if (doc.metadata.syncStatus === 'CONFLICT') {
          setMetadata(doc.metadata);
        }
      })
      .catch(() => {
        // File may have been deleted remotely; parent handles closing.
      });
    return () => {
      cancelled = true;
    };
  }, [fileId, storage, refreshToken]);

  const scheduleAutoSave = useCallback(
    (next: string) => {
      latestContentRef.current = next;
      dirtyRef.current = true;
      setSavePhase('dirty');

      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      const targetId = fileId;
      timerRef.current = setTimeout(() => {
        void persistNow(targetId, latestContentRef.current);
      }, 350);
    },
    [fileId, persistNow],
  );

  const applyNewContent = useCallback(
    (next: string, recordUndo = true) => {
      const previousSnapshot = latestContentRef.current;
      if (next === previousSnapshot) return;
      if (recordUndo) {
        setUndoStack((prev) => [...prev.slice(-49), previousSnapshot]);
        setRedoStack([]);
      }
      setContent(next);
      scheduleAutoSave(next);
    },
    [scheduleAutoSave],
  );

  const insertSnippetAtCursor = useCallback(
    (snippet: string) => {
      const el = textareaRef.current;
      const current = latestContentRef.current;
      const start = el ? el.selectionStart : current.length;
      const end = el ? el.selectionEnd : current.length;
      const next = current.slice(0, start) + snippet + current.slice(end);
      applyNewContent(next);
    },
    [applyNewContent],
  );

  useEffect(() => {
    if (
      insertImageRequest &&
      metadata?.kind === 'markdown' &&
      insertImageRequest.seq !== lastInsertedSeqRef.current
    ) {
      lastInsertedSeqRef.current = insertImageRequest.seq;
      insertSnippetAtCursor(
        `${formatImageMarkdown(insertImageRequest.image, folderDepthRef.current)}\n`,
      );
    }
  }, [insertImageRequest, metadata?.kind, insertSnippetAtCursor]);

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const currentSnapshot = latestContentRef.current;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((r) => [...r, currentSnapshot]);
    setContent(previous);
    scheduleAutoSave(previous);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const currentSnapshot = latestContentRef.current;
    const nextVal = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((u) => [...u, currentSnapshot]);
    setContent(nextVal);
    scheduleAutoSave(nextVal);
  };

  const handleFormat = (action: MarkdownFormatAction) => {
    const el = textareaRef.current;
    const selStart = el ? el.selectionStart : latestContentRef.current.length;
    const selEnd = el ? el.selectionEnd : latestContentRef.current.length;
    const result = applyMarkdownFormat(
      latestContentRef.current,
      selStart,
      selEnd,
      action,
    );
    applyNewContent(result.nextValue);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(
          result.nextSelectionStart,
          result.nextSelectionEnd,
        );
      }
    });
  };

  const handleImageFileSelected = async (file: File) => {
    setErrorMessage(null);
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      const uploaded = await uploadImageAsset(storage, {
        name: file.name || `image-${Date.now()}.png`,
        mimeType: file.type || undefined,
        data,
      });
      insertSnippetAtCursor(
        `${formatImageMarkdown(uploaded.metadata, folderDepthRef.current)}\n`,
      );
      onAssetsChanged?.();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to attach image.');
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (metadata?.kind !== 'markdown') return;
    const files = Array.from(e.clipboardData?.files ?? []);
    const imageFile = files.find((f) => f.type.startsWith('image/'));
    if (!imageFile) return;

    e.preventDefault();
    const ext = imageFile.type.split('/')[1] || 'png';
    const fileWithName =
      imageFile.name && imageFile.name !== 'image.png'
        ? imageFile
        : new File([imageFile], `pasted-${Date.now()}.${ext}`, { type: imageFile.type });
    await handleImageFileSelected(fileWithName);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;

    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      void persistNow(fileId, latestContentRef.current);
    } else if (key === 'b' && metadata?.kind === 'markdown') {
      e.preventDefault();
      handleFormat('bold');
    } else if (key === 'i' && metadata?.kind === 'markdown') {
      e.preventDefault();
      handleFormat('italic');
    } else if (key === 'z' && e.shiftKey) {
      e.preventDefault();
      handleRedo();
    } else if (key === 'z') {
      e.preventDefault();
      handleUndo();
    } else if (key === 'y') {
      e.preventDefault();
      handleRedo();
    }
  };

  const handleBack = async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (dirtyRef.current) {
      await persistNow(fileId, latestContentRef.current);
    }
    onBack();
  };

  const resolvePreviewImage = (src: string): string | null => {
    const matched = resolveImageMetadata(allFilesRef.current, src);
    if (matched && imageUrlMap[matched.id]) {
      return imageUrlMap[matched.id];
    }
    if (src.startsWith('https://') || src.startsWith('http://')) {
      return src;
    }
    return null;
  };

  const isMarkdown = metadata?.kind === 'markdown';

  const statusLabel =
    savePhase === 'loading'
      ? 'Loading...'
      : savePhase === 'saving'
        ? 'Saving locally...'
        : savePhase === 'dirty'
          ? 'Unsaved edits'
          : savePhase === 'error'
            ? 'Save error'
            : metadata?.syncStatus === 'SYNCED'
              ? 'Saved & Synced'
              : 'Saved locally (Pending sync)';

  return (
    <section className="editor-pane" aria-label="Note Editor">
      <div className="editor-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <button type="button" className="btn btn-sm" onClick={() => void handleBack()}>
            ← Back
          </button>
          <h2
            style={{
              margin: 0,
              fontSize: '16px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {metadata?.name ?? 'Note'}
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {isMarkdown && (
            <div role="group" aria-label="Editor view mode" style={{ display: 'flex', gap: '4px' }}>
              <button
                type="button"
                className={`btn btn-sm ${viewMode === 'edit' ? 'btn-primary' : ''}`}
                onClick={() => setViewMode('edit')}
              >
                Edit
              </button>
              <button
                type="button"
                className={`btn btn-sm ${viewMode === 'split' ? 'btn-primary' : ''}`}
                onClick={() => setViewMode('split')}
              >
                Split
              </button>
              <button
                type="button"
                className={`btn btn-sm ${viewMode === 'read' ? 'btn-primary' : ''}`}
                onClick={() => setViewMode('read')}
              >
                Read
              </button>
            </div>
          )}

          <span
            className={`status-pill ${
              savePhase === 'error'
                ? 'status-pill--error'
                : metadata?.syncStatus === 'SYNCED' && savePhase === 'saved'
                  ? 'status-pill--synced'
                  : 'status-pill--pending'
            }`}
          >
            {statusLabel}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void persistNow(fileId, latestContentRef.current)}
            disabled={savePhase === 'loading' || savePhase === 'saving'}
          >
            Save Now
          </button>
        </div>
      </div>

      {isMarkdown && viewMode !== 'read' && (
        <div className="editor-toolbar" role="toolbar" aria-label="Markdown formatting">
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('h1')}>
            H1
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('h2')}>
            H2
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('h3')}>
            H3
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('h4')}>
            H4
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('bold')}>
            Bold
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('italic')}>
            Italic
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('bullet')}>
            Bullet
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('ordered')}>
            Numbered
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('checklist')}>
            Checklist
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('quote')}>
            Quote
          </button>
          <button type="button" className="btn btn-sm" onClick={() => handleFormat('link')}>
            Link
          </button>
          <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
            + Image
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleImageFileSelected(file);
              }}
            />
          </label>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
          >
            Redo
          </button>
        </div>
      )}

      {errorMessage && (
        <p
          role="alert"
          style={{
            margin: '8px 16px 0',
            padding: '8px 10px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-coral-soft)',
            color: 'var(--accent-hibiscus)',
            fontSize: '13px',
          }}
        >
          {errorMessage}
        </p>
      )}

      <div
        className={`editor-body ${
          isMarkdown && viewMode === 'split' ? 'editor-body--split' : ''
        }`}
      >
        {(!isMarkdown || viewMode !== 'read') && (
          <textarea
            ref={textareaRef}
            aria-label="Note content"
            className="editor-textarea"
            value={content}
            onChange={(e) => applyNewContent(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => void handlePaste(e)}
            onBlur={() => {
              if (dirtyRef.current) {
                if (timerRef.current) {
                  clearTimeout(timerRef.current);
                  timerRef.current = null;
                }
                void persistNow(fileId, latestContentRef.current);
              }
            }}
            placeholder="Start writing..."
            disabled={savePhase === 'loading'}
          />
        )}

        {isMarkdown && viewMode !== 'edit' && (
          <MarkdownPreview
            source={content}
            onToggleChecklist={(lineIdx) =>
              applyNewContent(toggleChecklistAtLine(latestContentRef.current, lineIdx))
            }
            resolveImageSrc={resolvePreviewImage}
            onOpenImage={onOpenImage}
          />
        )}
      </div>
    </section>
  );
}
