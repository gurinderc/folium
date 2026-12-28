import type { AuthSession } from '@core/models';
import type { AuthenticationProvider } from '@storage/providers';
import { generatePkcePair, generateRandomToken } from './pkce';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_SCOPES = `${DRIVE_FILE_SCOPE} openid email profile`;

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

const PKCE_STATE_KEY = 'folium.oauth.pkce';
const CLIENT_ID_KEY = 'folium.oauth.clientId';

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export class UnsupportedAuthProviderError extends AuthenticationError {
  constructor(provider: string) {
    super(
      `Unsupported authentication provider "${provider}". Google authentication is the only supported mechanism.`,
    );
    this.name = 'UnsupportedAuthProviderError';
  }
}

export interface GoogleAuthConfig {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  fetchFn?: typeof fetch;
  navigateFn?: (url: string) => void;
}

interface PendingPkceState {
  state: string;
  verifier: string;
}

const UNAUTHENTICATED_SESSION: AuthSession = {
  authenticated: false,
  provider: 'google',
  email: null,
  displayName: null,
  expiresAt: null,
};

export function assertGoogleProvider(provider: string): void {
  if (provider !== 'google') {
    throw new UnsupportedAuthProviderError(provider);
  }
}

export class GoogleAuthProvider implements AuthenticationProvider {
  private session: AuthSession = { ...UNAUTHENTICATED_SESSION };
  // Tokens are kept strictly in memory (never written to localStorage or files per Section 10.2).
  private accessToken: string | null = null;
  private listeners = new Set<(session: AuthSession) => void>();
  private inMemoryPkce: PendingPkceState | null = null;
  private readonly fetchFn: typeof fetch;
  private readonly navigateFn: (url: string) => void;
  private clientId: string;
  private readonly clientSecret?: string;
  private readonly redirectUri: string;

  constructor(config: GoogleAuthConfig) {
    const persistedClientId = this.getSessionStorage()?.getItem(CLIENT_ID_KEY) ?? '';
    this.clientId = config.clientId.trim() || persistedClientId.trim();
    this.clientSecret = config.clientSecret?.trim() || undefined;
    this.redirectUri = config.redirectUri;
    this.fetchFn = config.fetchFn ?? ((input, init) => fetch(input, init));
    this.navigateFn =
      config.navigateFn ??
      ((url: string) => {
        if (typeof window !== 'undefined' && window.location) {
          window.location.assign(url);
        }
      });
  }

  isConfigured(): boolean {
    return this.clientId.length > 0;
  }

  setClientId(clientId: string): void {
    this.clientId = clientId.trim();
    const storage = this.getSessionStorage();
    if (storage) {
      if (this.clientId) {
        storage.setItem(CLIENT_ID_KEY, this.clientId);
      } else {
        storage.removeItem(CLIENT_ID_KEY);
      }
    }
  }

  getClientId(): string {
    return this.clientId;
  }

  getSession(): AuthSession {
    return { ...this.session };
  }

  async getAccessToken(): Promise<string | null> {
    if (!this.accessToken || !this.session.authenticated) {
      return null;
    }
    if (this.session.expiresAt !== null && Date.now() >= this.session.expiresAt) {
      await this.logout();
      return null;
    }
    return this.accessToken;
  }

  async buildAuthorizationUrl(): Promise<string> {
    if (!this.clientId) {
      throw new AuthenticationError(
        'Google OAuth Client ID is not configured. See docs/google-oauth-setup.md.',
      );
    }

    const { verifier, challenge } = await generatePkcePair();
    const state = generateRandomToken(16);
    this.storePendingPkce({ state, verifier });

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'online',
      prompt: 'consent',
    });

    return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  }

  async beginLogin(): Promise<AuthSession> {
    const authUrl = await this.buildAuthorizationUrl();
    this.navigateFn(authUrl);
    return this.getSession();
  }

  async handleRedirectCallback(callbackUrl: string): Promise<AuthSession> {
    const url = new URL(callbackUrl);
    const errorParam = url.searchParams.get('error');
    if (errorParam) {
      this.clearPendingPkce();
      throw new AuthenticationError(`Google sign-in denied: ${errorParam}`);
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) {
      throw new AuthenticationError('Missing authorization code or state in OAuth callback.');
    }

    const pending = this.consumePendingPkce();
    if (!pending || pending.state !== state) {
      throw new AuthenticationError('OAuth state mismatch. Sign-in aborted for security.');
    }

    const bodyParams: Record<string, string> = {
      client_id: this.clientId,
      code,
      code_verifier: pending.verifier,
      grant_type: 'authorization_code',
      redirect_uri: this.redirectUri,
    };
    if (this.clientSecret) {
      bodyParams.client_secret = this.clientSecret;
    }
    const body = new URLSearchParams(bodyParams);

    const tokenRes = await this.fetchFn(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!tokenRes.ok) {
      throw new AuthenticationError(`Google token exchange failed (HTTP ${tokenRes.status}).`);
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!tokenData.access_token) {
      throw new AuthenticationError('Google token response did not contain an access token.');
    }

    this.accessToken = tokenData.access_token;
    const expiresInMs = (tokenData.expires_in ?? 3600) * 1000;

    let email: string | null = null;
    let displayName: string | null = null;
    try {
      const profileRes = await this.fetchFn(GOOGLE_USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
      });
      if (profileRes.ok) {
        const profile = (await profileRes.json()) as {
          email?: string;
          name?: string;
        };
        email = profile.email ?? null;
        displayName = profile.name ?? null;
      }
    } catch {
      // Non-fatal: Drive access remains functional even if userinfo fails.
    }

    this.updateSession({
      authenticated: true,
      provider: 'google',
      email,
      displayName,
      expiresAt: Date.now() + expiresInMs,
    });

    return this.getSession();
  }

  async logout(): Promise<void> {
    this.accessToken = null;
    this.clearPendingPkce();
    this.updateSession({ ...UNAUTHENTICATED_SESSION });
  }

  async revokeAccess(): Promise<void> {
    const token = this.accessToken;
    this.accessToken = null;
    this.clearPendingPkce();
    this.updateSession({ ...UNAUTHENTICATED_SESSION });

    if (token) {
      const res = await this.fetchFn(GOOGLE_REVOKE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
      });
      if (!res.ok) {
        throw new AuthenticationError(
          `Google token revocation failed (HTTP ${res.status}). Local session was cleared.`,
        );
      }
    }
  }

  subscribe(listener: (session: AuthSession) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateSession(next: AuthSession): void {
    this.session = next;
    const snapshot = this.getSession();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private getSessionStorage(): Storage | null {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        return window.sessionStorage;
      }
      if (typeof sessionStorage !== 'undefined') {
        return sessionStorage;
      }
    } catch {
      return null;
    }
    return null;
  }

  private storePendingPkce(pending: PendingPkceState): void {
    this.inMemoryPkce = pending;
    this.getSessionStorage()?.setItem(PKCE_STATE_KEY, JSON.stringify(pending));
  }

  private consumePendingPkce(): PendingPkceState | null {
    const fromMem = this.inMemoryPkce;
    this.inMemoryPkce = null;

    let fromStorage: PendingPkceState | null = null;
    const storage = this.getSessionStorage();
    if (storage) {
      const raw = storage.getItem(PKCE_STATE_KEY);
      storage.removeItem(PKCE_STATE_KEY);
      if (raw) {
        try {
          fromStorage = JSON.parse(raw) as PendingPkceState;
        } catch {
          fromStorage = null;
        }
      }
    }

    return fromMem ?? fromStorage;
  }

  private clearPendingPkce(): void {
    this.inMemoryPkce = null;
    this.getSessionStorage()?.removeItem(PKCE_STATE_KEY);
  }
}
