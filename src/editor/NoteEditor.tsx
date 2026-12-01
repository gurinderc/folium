import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileMetadata } from '@core/models';
import type { StorageProvider } from '@storage/providers';

interface NoteEditorProps {
  storage: StorageProvider;
  fileId: string;
  onBack: () => void;
  onDocumentSaved: (metadata: FileMetadata) => void;
}

type SavePhase = 'loading' | 'saved' | 'dirty' | 'saving' | 'error';

export function NoteEditor({
  storage,
  fileId,
  onBack,
  onDocumentSaved,
}: NoteEditorProps) {
  const [metadata, setMetadata] = useState<FileMetadata | null>(null);
  const [content, setContent] = useState('');
  const [savePhase, setSavePhase] = useState<SavePhase>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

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

    let cancelled = false;
    storage
      .readTextDocument(fileId)
      .then((doc) => {
        if (cancelled) return;
        setMetadata(doc.metadata);
        setContent(doc.content);
        latestContentRef.current = doc.content;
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

  const handleContentChange = (next: string) => {
    setContent(next);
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

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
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

      <textarea
        aria-label="Note content"
        className="editor-textarea"
        value={content}
        onChange={(e) => handleContentChange(e.target.value)}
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
    </section>
  );
}
