/**
 * Google OAuth code flow, hand-rolled on global fetch.
 *
 * No OAuth library: the locked stack forbids silent dependency additions
 * (AGENTS.md — record in plan.md and ask first), and Google's flow here is
 * one redirect plus one token POST. Blueprint rule: "Login: Google sign-in
 * only. No email and password in v1."
 */

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** The only issuers Google documents for id_tokens. */
export const GOOGLE_ISSUERS: ReadonlySet<string> = new Set([
  'accounts.google.com',
  'https://accounts.google.com',
]);

export interface OauthClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** What the id_token proves: the Google account (sub) and its verified email. */
export interface GoogleIdentity {
  googleId: string;
  email: string;
}

/** The parts of Google the routes need — injectable so tests run offline. */
export interface GoogleOauth {
  buildAuthUrl(state: string): string;
  exchangeCodeForIdentity(code: string): Promise<GoogleIdentity>;
}

export function buildAuthUrl(config: OauthClientConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    // openid email fills the whole users row (google_id, email) — the
    // blueprint's login identity has no name or picture column.
    scope: 'openid email',
    state,
    // Friend-testers switch accounts; always let them pick.
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

/** Exchange the authorization code for Google's id_token (server-to-server). */
export async function exchangeCode(
  config: OauthClientConfig,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const body = new URLSearchParams({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    // Google's error fields explain misconfiguration; the client secret is
    // never in the response, and never in the thrown message.
    const data = (await res.json().catch(() => null)) as {
      error?: unknown;
      error_description?: unknown;
    } | null;
    const detail =
      typeof data?.error_description === 'string'
        ? data.error_description
        : typeof data?.error === 'string'
          ? data.error
          : '';
    throw new Error(
      `google token exchange failed: HTTP ${res.status}${detail ? ` (${detail})` : ''}`,
    );
  }
  const data = (await res.json()) as { id_token?: unknown };
  if (typeof data.id_token !== 'string' || data.id_token === '') {
    throw new Error('google token exchange returned no id_token');
  }
  return data.id_token;
}

interface IdTokenPayload {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  exp?: unknown;
}

/**
 * Extract and verify the identity from Google's id_token.
 *
 * The token arrives straight from the token endpoint, inside the same TLS
 * call made by exchangeCode — there is no other source of id_tokens in this
 * flow, so payload integrity is guaranteed by the channel and a local
 * signature check would add nothing. The claims are still verified to rule
 * out mix-ups and staleness: right client (aud), right issuer (iss), not
 * expired (exp), and an email Google itself verified.
 */
export function verifyIdToken(
  idToken: string,
  clientId: string,
): GoogleIdentity {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('malformed id_token');
  }
  let payload: IdTokenPayload;
  try {
    payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as IdTokenPayload;
  } catch {
    throw new Error('id_token payload is not valid JSON');
  }
  if (payload.aud !== clientId) {
    throw new Error('id_token aud mismatch');
  }
  if (typeof payload.iss !== 'string' || !GOOGLE_ISSUERS.has(payload.iss)) {
    throw new Error('id_token iss mismatch');
  }
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
    throw new Error('id_token expired');
  }
  if (
    payload.email_verified !== true ||
    typeof payload.email !== 'string' ||
    payload.email === ''
  ) {
    throw new Error('id_token email is not verified');
  }
  if (typeof payload.sub !== 'string' || payload.sub === '') {
    throw new Error('id_token missing sub');
  }
  return { googleId: payload.sub, email: payload.email };
}

/** The real Google wiring, used everywhere except tests. */
export function realGoogleOauth(
  config: OauthClientConfig,
  fetchImpl: typeof fetch = fetch,
): GoogleOauth {
  return {
    buildAuthUrl: (state: string) => buildAuthUrl(config, state),
    exchangeCodeForIdentity: async (code: string) =>
      verifyIdToken(
        await exchangeCode(config, code, fetchImpl),
        config.clientId,
      ),
  };
}
