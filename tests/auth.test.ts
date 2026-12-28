import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthenticationError,
  DRIVE_FILE_SCOPE,
  GoogleAuthProvider,
  UnsupportedAuthProviderError,
  assertGoogleProvider,
} from '../src/auth/google-auth-provider';
import { generatePkcePair } from '../src/auth/pkce';

describe('PKCE generation', () => {
  it('generates distinct verifiers and valid URL-safe S256 challenges', async () => {
    const first = await generatePkcePair();
    const second = await generatePkcePair();
    expect(first.verifier).not.toBe(second.verifier);
    expect(first.verifier.length).toBeGreaterThanOrEqual(43);
    expect(first.challenge).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('GoogleAuthProvider', () => {
  beforeEach(() => {
    window.localStorage?.clear();
    window.sessionStorage?.clear();
  });

  it('denies non-Google authentication providers (AT-002)', () => {
    expect(() => assertGoogleProvider('google')).not.toThrow();
    expect(() => assertGoogleProvider('email')).toThrow(UnsupportedAuthProviderError);
    expect(() => assertGoogleProvider('github')).toThrow(UnsupportedAuthProviderError);
  });

  it('builds OAuth URL with drive.file scope and PKCE S256', async () => {
    let redirectedTo = '';
    const auth = new GoogleAuthProvider({
      clientId: 'test-client.apps.googleusercontent.com',
      redirectUri: 'http://localhost:1420',
      navigateFn: (url) => {
        redirectedTo = url;
      },
    });

    await auth.beginLogin();
    const parsed = new URL(redirectedTo);
    expect(parsed.origin).toBe('https://accounts.google.com');
    expect(parsed.searchParams.get('client_id')).toBe(
      'test-client.apps.googleusercontent.com',
    );
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('scope')).toContain(DRIVE_FILE_SCOPE);
    expect(parsed.searchParams.get('state')).toBeTruthy();
  });

  it('authenticates via callback, keeps tokens out of localStorage, and clears on logout/revoke (AT-001, AT-011)', async () => {
    let redirectedTo = '';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(
          JSON.stringify({ access_token: 'ya29.secret-token', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('oauth2/v3/userinfo')) {
        return new Response(
          JSON.stringify({ email: 'notes@example.com', name: 'Palm Reader' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('oauth2.googleapis.com/revoke')) {
        return new Response('', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const auth = new GoogleAuthProvider({
      clientId: 'test-client.apps.googleusercontent.com',
      redirectUri: 'http://localhost:1420',
      fetchFn: fetchMock,
      navigateFn: (url) => {
        redirectedTo = url;
      },
    });

    await auth.beginLogin();
    const state = new URL(redirectedTo).searchParams.get('state')!;
    const session = await auth.handleRedirectCallback(
      `http://localhost:1420/?code=auth-code-123&state=${state}`,
    );

    expect(session.authenticated).toBe(true);
    expect(session.email).toBe('notes@example.com');
    expect(await auth.getAccessToken()).toBe('ya29.secret-token');
    // Section 10.2: Avoid persistent browser token storage.
    expect(window.localStorage?.length ?? 0).toBe(0);
    expect(window.sessionStorage?.length ?? 0).toBe(0);

    await auth.revokeAccess();
    expect(auth.getSession().authenticated).toBe(false);
    expect(await auth.getAccessToken()).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('oauth2.googleapis.com/revoke'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('rejects OAuth callbacks with mismatched state', async () => {
    const auth = new GoogleAuthProvider({
      clientId: 'test-client.apps.googleusercontent.com',
      redirectUri: 'http://localhost:1420',
      navigateFn: () => {},
    });
    await auth.beginLogin();

    await expect(
      auth.handleRedirectCallback('http://localhost:1420/?code=abc&state=tampered'),
    ).rejects.toThrow(AuthenticationError);
  });

  it('persists client ID set via form across OAuth redirect and reports revoke failures', async () => {
    const auth = new GoogleAuthProvider({
      clientId: '',
      redirectUri: 'http://localhost:1420',
      fetchFn: async () => new Response('Revoke failed', { status: 400 }),
      navigateFn: () => {},
    });
    auth.setClientId('form-client.apps.googleusercontent.com');

    // Simulate page reload after OAuth redirect: new provider instance picks up clientId
    const reloaded = new GoogleAuthProvider({
      clientId: '',
      redirectUri: 'http://localhost:1420',
      fetchFn: async (input) => {
        const url = String(input);
        if (url.includes('oauth2.googleapis.com/token')) {
          return new Response(
            JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }),
            { status: 200 },
          );
        }
        if (url.includes('oauth2.googleapis.com/revoke')) {
          return new Response('Bad Request', { status: 400 });
        }
        return new Response('{}', { status: 200 });
      },
      navigateFn: () => {},
    });
    expect(reloaded.getClientId()).toBe('form-client.apps.googleusercontent.com');

    const authUrl = await reloaded.buildAuthorizationUrl();
    const state = new URL(authUrl).searchParams.get('state')!;
    await reloaded.handleRedirectCallback(`http://localhost:1420/?code=ok&state=${state}`);

    await expect(reloaded.revokeAccess()).rejects.toThrow(AuthenticationError);
    expect(reloaded.getSession().authenticated).toBe(false);
  });
});
