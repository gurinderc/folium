import type { ConflictCopy } from '@core/models';
import type { ConflictResolutionChoice } from '@core/sync/sync-engine';

interface ConflictResolverProps {
  conflicts: ConflictCopy[];
  onResolve: (conflictId: string, choice: ConflictResolutionChoice) => Promise<void>;
}

export function ConflictResolver({ conflicts, onResolve }: ConflictResolverProps) {
  if (conflicts.length === 0) return null;

  return (
    <section
      aria-label="Synchronisation Conflicts"
      style={{
        margin: '12px 16px',
        padding: '14px 16px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid #f4b79b',
        background: 'var(--accent-coral-soft)',
      }}
    >
      <h2 style={{ margin: '0 0 8px', fontSize: '15px', color: 'var(--accent-hibiscus)' }}>
        Synchronisation Conflicts ({conflicts.length})
      </h2>
      <p style={{ margin: '0 0 12px', fontSize: '13px', color: 'var(--text-primary)' }}>
        Both local and Google Drive copies changed before syncing. Choose which version to
        keep or retain both without losing any data.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {conflicts.map((conflict) => (
          <div
            key={conflict.id}
            style={{
              padding: '12px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: '8px' }}>{conflict.fileName}</div>

            {typeof conflict.localContent === 'string' &&
            typeof conflict.remoteContent === 'string' ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '8px',
                  marginBottom: '10px',
                }}
              >
                <div>
                  <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Local version
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: '8px',
                      background: 'var(--bg-canvas)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: '12px',
                      maxHeight: '120px',
                      overflow: 'auto',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {conflict.localContent}
                  </pre>
                </div>
                <div>
                  <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Google Drive version
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: '8px',
                      background: 'var(--bg-canvas)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: '12px',
                      maxHeight: '120px',
                      overflow: 'auto',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {conflict.remoteContent}
                  </pre>
                </div>
              </div>
            ) : (
              <p style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                Binary file conflict detected.
              </p>
            )}

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void onResolve(conflict.id, 'keep-local')}
              >
                Keep Local
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void onResolve(conflict.id, 'keep-remote')}
              >
                Keep Remote
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void onResolve(conflict.id, 'keep-both')}
              >
                Keep Both
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
