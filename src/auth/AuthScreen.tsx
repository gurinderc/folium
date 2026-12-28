import { useState } from 'react';
import { GoogleAuthProvider } from './google-auth-provider';

interface AuthScreenProps {
  authProvider: GoogleAuthProvider;
  onContinueLocalOnly: () => void;
  errorMessage?: string | null;
}

export function AuthScreen({
  authProvider,
  onContinueLocalOnly,
  errorMessage,
}: AuthScreenProps) {
  const [clientIdInput, setClientIdInput] = useState(authProvider.getClientId());
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const visibleError = localError ?? errorMessage ?? null;

  const handleGoogleSignIn = async () => {
    setLocalError(null);
    if (clientIdInput.trim()) {
      authProvider.setClientId(clientIdInput.trim());
    }
    if (!authProvider.isConfigured()) {
      setLocalError(
        'Enter your Google OAuth Client ID (see docs/google-oauth-setup.md) or use Local-Only mode below.',
      );
      return;
    }

    setBusy(true);
    try {
      await authProvider.beginLogin();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Sign-in failed.');
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Google Authentication"
      style={{
        margin: '48px auto',
        padding: '28px',
        maxWidth: '460px',
        width: '100%',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
      }}
    >
      <h1 style={{ marginTop: 0, marginBottom: '8px', fontSize: '20px' }}>
        Sign in to Folium
      </h1>
      <p style={{ marginTop: 0, color: 'var(--text-secondary)', fontSize: '14px' }}>
        Google authentication is the only supported account mechanism. Your notes stay in
        your own Google Drive folder as ordinary Markdown, text, and image files.
      </p>

      {!authProvider.getClientId() && (
        <div style={{ marginBottom: '14px' }}>
          <label
            htmlFor="google-client-id"
            style={{
              display: 'block',
              fontSize: '13px',
              fontWeight: 500,
              marginBottom: '6px',
            }}
          >
            Google OAuth Client ID (optional here or set <code>VITE_GOOGLE_CLIENT_ID</code>)
          </label>
          <input
            id="google-client-id"
            type="text"
            value={clientIdInput}
            onChange={(e) => setClientIdInput(e.target.value)}
            placeholder="123456789-abc.apps.googleusercontent.com"
            style={{
              width: '100%',
              padding: '8px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-canvas)',
              fontSize: '13px',
            }}
          />
        </div>
      )}

      {visibleError && (
        <p
          role="alert"
          style={{
            padding: '10px 12px',
            marginBottom: '14px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-coral-soft)',
            color: 'var(--accent-hibiscus)',
            fontSize: '13px',
          }}
        >
          {visibleError}
        </p>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleGoogleSignIn}
          disabled={busy}
        >
          {busy ? 'Redirecting to Google...' : 'Sign in with Google'}
        </button>

        <button
          type="button"
          className="btn"
          onClick={onContinueLocalOnly}
          disabled={busy}
        >
          Continue in Local-Only Mode (No Cloud Sync)
        </button>
      </div>
    </section>
  );
}
