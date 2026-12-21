import { LogoutResponseSchema, MeResponseSchema } from '@tempercv/shared';
import { type Request, type Response, Router } from 'express';
import { parseCookies } from './cookies';
import type { GoogleOauth } from './google';
import {
  hashToken,
  newToken,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  STATE_COOKIE,
  STATE_TTL_MS,
  tokensEqual,
} from './session';
import type { AuthStore, User } from './store';

/**
 * P1.3 Google sign-in: OAuth code flow, a users row, DB-backed session
 * cookies, the protected identity route and logout.
 *
 * The app factory composes this router (index.ts passes the real Google
 * wiring and the pg-backed store; tests pass fakes), so nothing here talks
 * to Google or Postgres directly.
 */
export interface AuthMount {
  store: AuthStore;
  /**
   * Null when Google creds are not configured: sign-in routes answer 503
   * with the fix, while /me and /logout keep working.
   */
  google: GoogleOauth | null;
  /** The web app origin the browser is redirected back to. */
  webOrigin: string;
}

const NOT_CONFIGURED =
  'Google sign-in is not configured — set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (see .env.example)';

export function createAuthRouter({
  store,
  google,
  webOrigin,
}: AuthMount): Router {
  const router = Router();

  /** Send the browser home with a reason it can render. */
  const fail = (res: Response, reason: string): void => {
    res.redirect(`${webOrigin}/?authError=${encodeURIComponent(reason)}`);
  };

  // Step 1: send the browser to Google, with a state cookie for the round trip.
  router.get('/google', (_req: Request, res: Response) => {
    if (!google) {
      res.status(503).json({ message: NOT_CONFIGURED });
      return;
    }
    const state = newToken();
    res.cookie(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: STATE_TTL_MS,
      path: '/api/auth',
    });
    res.redirect(google.buildAuthUrl(state));
  });

  // Step 2: Google returns here with a code. Exchange it, upsert the users
  // row, create the session, send the browser home with the session cookie.
  router.get('/google/callback', async (req: Request, res: Response) => {
    if (!google) {
      res.status(503).json({ message: NOT_CONFIGURED });
      return;
    }
    const expectedState = parseCookies(req.headers.cookie)[STATE_COOKIE];
    const returnedState =
      typeof req.query.state === 'string' ? req.query.state : '';
    res.clearCookie(STATE_COOKIE, { path: '/api/auth' });
    if (
      !expectedState ||
      !returnedState ||
      !tokensEqual(expectedState, returnedState)
    ) {
      fail(res, 'state_mismatch');
      return;
    }
    if (typeof req.query.error === 'string' && req.query.error !== '') {
      fail(res, `google_${req.query.error}`);
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code) {
      fail(res, 'missing_code');
      return;
    }
    try {
      const identity = await google.exchangeCodeForIdentity(code);
      const user = await store.upsertUserByGoogleId(
        identity.googleId,
        identity.email,
      );
      const token = newToken();
      await store.createSession(
        user.id,
        hashToken(token),
        new Date(Date.now() + SESSION_TTL_MS),
      );
      // Opportunistic expiry sweep; a failure never blocks a sign-in.
      void store.deleteExpiredSessions().catch(() => {});
      res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: SESSION_TTL_MS,
        path: '/',
        secure: webOrigin.startsWith('https://'),
      });
      res.redirect(`${webOrigin}/`);
    } catch (err) {
      // Status/reason only — never the token, never the client secret.
      console.error(
        `auth: google sign-in failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      fail(res, 'exchange_failed');
      return;
    }
  });

  /** The signed-in user, or null. Cookie tokens are hashed before lookup. */
  const sessionUser = async (req: Request): Promise<User | null> => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) {
      return null;
    }
    return store.findSessionUser(hashToken(token));
  };

  // Protected: the P1.3 identity route.
  router.get('/me', async (req: Request, res: Response) => {
    const user = await sessionUser(req);
    if (!user) {
      res.status(401).json({ message: 'Not signed in' });
      return;
    }
    res.json(MeResponseSchema.parse({ user }));
  });

  // Protected: delete the session row, clear the cookie.
  router.post('/logout', async (req: Request, res: Response) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token || (await store.findSessionUser(hashToken(token))) === null) {
      res.status(401).json({ message: 'Not signed in' });
      return;
    }
    await store.deleteSession(hashToken(token));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json(LogoutResponseSchema.parse({ ok: true }));
  });

  return router;
}
