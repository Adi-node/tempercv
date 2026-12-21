import { MeResponseSchema } from '@tempercv/shared';
import request, { type Response } from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import type { GoogleOauth } from './google';
import { type MemoryAuthStore, memoryAuthStore } from './memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE, STATE_COOKIE } from './session';

const WEB_ORIGIN = 'http://localhost:5173';

function fakeGoogle(overrides: Partial<GoogleOauth> = {}): GoogleOauth {
  return {
    buildAuthUrl: (state: string) =>
      `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`,
    exchangeCodeForIdentity: async () => ({
      googleId: 'google-sub-123',
      email: 'tester@example.com',
    }),
    ...overrides,
  };
}

function authedApp(google: GoogleOauth | null = fakeGoogle()): {
  app: ReturnType<typeof createApp>;
  store: MemoryAuthStore;
} {
  const store = memoryAuthStore();
  const app = createApp(undefined, { store, google, webOrigin: WEB_ORIGIN });
  return { app, store };
}

function setCookies(res: Response): string[] {
  const raw: unknown = res.headers['set-cookie'];
  if (Array.isArray(raw)) {
    return raw as string[];
  }
  return typeof raw === 'string' ? [raw] : [];
}

function cookieValue(res: Response, name: string): string | undefined {
  const prefix = `${name}=`;
  for (const header of setCookies(res)) {
    if (header.startsWith(prefix)) {
      return header.slice(prefix.length).split(';')[0];
    }
  }
  return undefined;
}

/** Drive step 1 of the OAuth flow and return the state cookie's value. */
async function startSignIn(app: ReturnType<typeof createApp>): Promise<string> {
  const res = await request(app).get('/api/auth/google');
  const state = cookieValue(res, STATE_COOKIE);
  expect(state).toBeDefined();
  return state as string;
}

/**
 * Drive the OAuth callback. `state` goes in the cookie; `queryState`
 * (defaults to the same value) goes in the URL — the mismatch test
 * diverges them.
 */
async function finishSignIn(
  app: ReturnType<typeof createApp>,
  state: string,
  query = 'code=good',
  queryState = state,
): Promise<Response> {
  return request(app)
    .get(`/api/auth/google/callback?${query}&state=${queryState}`)
    .set('Cookie', `${STATE_COOKIE}=${state}`);
}

describe('GET /api/auth/google', () => {
  it('redirects to Google with a fresh state cookie', async () => {
    const { app } = authedApp();
    const res = await request(app).get('/api/auth/google');

    expect(res.status).toBe(302);
    expect(res.headers.location).toContain(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    const state = cookieValue(res, STATE_COOKIE);
    expect(state).toBeDefined();
    expect(res.headers.location).toContain(`state=${state}`);
  });

  it('answers 503 with setup guidance when Google is not configured', async () => {
    const { app } = authedApp(null);
    const res = await request(app).get('/api/auth/google');

    expect(res.status).toBe(503);
    expect(res.body.message).toContain('GOOGLE_CLIENT_ID');
  });
});

describe('GET /api/auth/google/callback', () => {
  it('rejects a round trip without the state cookie', async () => {
    const { app, store } = authedApp();
    const res = await request(app).get(
      '/api/auth/google/callback?code=c&state=whatever',
    );

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(
      `${WEB_ORIGIN}/?authError=state_mismatch`,
    );
    expect(store.sessions.size).toBe(0);
  });

  it('rejects a mismatched state', async () => {
    const { app, store } = authedApp();
    const state = await startSignIn(app);
    const res = await finishSignIn(app, state, 'code=good', `not-${state}`);

    expect(res.headers.location).toBe(
      `${WEB_ORIGIN}/?authError=state_mismatch`,
    );
    expect(store.sessions.size).toBe(0);
  });

  it('passes Google-side errors through as authError', async () => {
    const { app, store } = authedApp();
    const state = await startSignIn(app);
    const res = await finishSignIn(app, state, 'code=&error=access_denied');

    expect(res.headers.location).toBe(
      `${WEB_ORIGIN}/?authError=google_access_denied`,
    );
    expect(store.sessions.size).toBe(0);
  });

  it('completes the sign-in: users row, session row, cookie, then /me', async () => {
    const { app, store } = authedApp();
    const state = await startSignIn(app);
    const res = await finishSignIn(app, state);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB_ORIGIN}/`);

    // The users row exists (google_id is the stable identity)…
    expect(store.users.get('google-sub-123')?.email).toBe('tester@example.com');
    // …and the session row stores the token's hash, never the token.
    const sessionToken = cookieValue(res, SESSION_COOKIE);
    expect(sessionToken).toBeDefined();
    expect(store.sessions.has(hashToken(sessionToken as string))).toBe(true);

    // The protected route returns the identity for that cookie.
    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `${SESSION_COOKIE}=${sessionToken}`);
    expect(me.status).toBe(200);
    const parsed = MeResponseSchema.parse(me.body);
    expect(parsed.user.email).toBe('tester@example.com');
  });

  it('re-sign-in updates the email on the same google_id', async () => {
    const { app, store } = authedApp(
      fakeGoogle({
        exchangeCodeForIdentity: async () => ({
          googleId: 'google-sub-123',
          email: 'new@example.com',
        }),
      }),
    );

    await finishSignIn(app, await startSignIn(app));
    await finishSignIn(app, await startSignIn(app));

    expect(store.users.size).toBe(1);
    expect(store.users.get('google-sub-123')?.email).toBe('new@example.com');
  });

  it('redirects with authError when the token exchange fails', async () => {
    const { app, store } = authedApp(
      fakeGoogle({
        exchangeCodeForIdentity: async () => {
          throw new Error('google token exchange failed: HTTP 400');
        },
      }),
    );
    const state = await startSignIn(app);
    const res = await finishSignIn(app, state, 'code=bad');

    expect(res.headers.location).toBe(
      `${WEB_ORIGIN}/?authError=exchange_failed`,
    );
    expect(store.sessions.size).toBe(0);
  });
});

describe('GET /api/auth/me', () => {
  it('is 401 without a session cookie', async () => {
    const { app } = authedApp();
    const res = await request(app).get('/api/auth/me');

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Not signed in');
  });

  it('is 401 for an expired session', async () => {
    const { app, store } = authedApp();
    const user = await store.upsertUserByGoogleId('g-1', 'a@example.com');
    const token = newToken();
    await store.createSession(
      user.id,
      hashToken(token),
      new Date(Date.now() - 1),
    );

    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });

  it('is 401 for a token that matches no session', async () => {
    const { app } = authedApp();
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `${SESSION_COOKIE}=${newToken()}`);

    expect(res.status).toBe(401);
  });
});

describe('POST /api/auth/logout', () => {
  it('deletes the session, clears the cookie and then /me is 401', async () => {
    const { app, store } = authedApp();
    const user = await store.upsertUserByGoogleId('g-1', 'a@example.com');
    const token = newToken();
    await store.createSession(
      user.id,
      hashToken(token),
      new Date(Date.now() + 60_000),
    );

    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(store.sessions.has(hashToken(token))).toBe(false);

    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(me.status).toBe(401);
  });

  it('is 401 without a valid session', async () => {
    const { app } = authedApp();

    expect((await request(app).post('/api/auth/logout')).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/auth/logout')
          .set('Cookie', `${SESSION_COOKIE}=${newToken()}`)
      ).status,
    ).toBe(401);
  });
});

describe('auth routes without an AuthMount', () => {
  it('are simply not mounted (404)', async () => {
    const res = await request(createApp()).get('/api/auth/me');

    expect(res.status).toBe(404);
  });
});
