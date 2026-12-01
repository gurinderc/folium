import { useState } from 'react';

type Screen = 'library' | 'settings';

export function App() {
  const [screen, setScreen] = useState<Screen>('library');

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand" aria-label="Folium">
          <span aria-hidden="true">🌿</span>
          <span>Folium</span>
        </div>
        <nav className="app-nav" aria-label="Primary navigation">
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
      </header>

      <main className="app-main">
        {screen === 'library' ? (
          <section style={{ padding: '24px', maxWidth: '720px' }}>
            <h1 style={{ marginTop: 0, fontSize: '20px' }}>Library</h1>
            <p style={{ color: 'var(--text-secondary)' }}>
              Your notes. Your files. Your space.
            </p>
          </section>
        ) : (
          <section style={{ padding: '24px', maxWidth: '720px' }}>
            <h1 style={{ marginTop: 0, fontSize: '20px' }}>Settings</h1>
            <p style={{ color: 'var(--text-secondary)' }}>
              Google account, Drive folder, local cache, and synchronisation settings.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
