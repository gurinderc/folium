import { useCallback, useEffect, useRef, useState } from 'react';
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
  onBack: () => void;
  onDocumentSaved: (metadata: FileMetadata) => void;
  resolveImageSrc?: (src: string) => string | null;
  onOpenImage?: (src: string, alt: string) => void;
}

type SavePhase = 'loading' | 'saved' | 'dirty' | 'saving' | 'error';
type ViewMode = 'edit' | 'split' | 'read';

export function NoteEditor({
  storage,
  fileId,
  onBack,
  onDocumentSaved,
  resolveImageSrc,
  onOpenImage,
}: NoteEditorProps) {
  const [metadata, setMetadata] = useState<FileMetadata | null>(null);
  const [content, setContent] = useState('');
  const [savePhase, setSavePhase] = useState<SavePhase>('loading');
  const [viewMode, setViewMode] = useState<ViewMode>('edit');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const latestContentRef = useRef(content);
  const dirtyRef = useRef(false);
  const activeFileIdRef = useRef(fileId);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persistNow = useCallback(
    async (targetFileId: string, nextContent: string) => {
      if (!dirtyRef.current) return;
      setSavePhase('saving');
      setErrorMessage(null);
      try {
        const updated = await storage.updateTextDocument(targetFileId, nextContent);
        if (activeFileIdRef.current === targetFileId) {
          setMetadata(updated.metadata);
          dirtyRef.current = false;
          setSavePhase('saved');
          onDocumentSaved(updated.metadata);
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

  useEffect(() => {
    activeFileIdRef.current = fileId;
    dirtyRef.current = false;
    setSavePhase('loading');
    setErrorMessage(null);
    setUndoStack([]);
    setRedoStack([]);

    let cancelled = false;
    storage
      .readTextDocument(fileId)
      .then((doc) => {
        if (cancelled) return;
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
    };
  }, [fileId, storage]);

  const scheduleAutoSave = (next: string) => {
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
  };

  const applyNewContent = (next: string, recordUndo = true) => {
    const previousSnapshot = latestContentRef.current;
    if (next === previousSnapshot) return;
    if (recordUndo) {
      setUndoStack((prev) => [...prev.slice(-49), previousSnapshot]);
      setRedoStack([]);
    }
    setContent(next);
    scheduleAutoSave(next);
  };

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
            resolveImageSrc={resolveImageSrc}
            onOpenImage={onOpenImage}
          />
        )}
      </div>
    </section>
  );
}
