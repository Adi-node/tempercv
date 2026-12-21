import { describe, expect, it } from 'vitest';
import {
  buildAuthUrl,
  exchangeCode,
  GOOGLE_AUTH_URL,
  GOOGLE_TOKEN_URL,
  type OauthClientConfig,
  realGoogleOauth,
  verifyIdToken,
} from './google';

const CONFIG: OauthClientConfig = {
  clientId: 'client-1.apps.googleusercontent.com',
  clientSecret: 'secret-1',
  redirectUri: 'http://localhost:3000/api/auth/google/callback',
};

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Fake JWT: only the payload matters — see verifyIdToken's doc comment. */
function idToken(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(payload)}.unused`;
}

const VALID_PAYLOAD = {
  iss: 'https://accounts.google.com',
  aud: CONFIG.clientId,
  sub: 'google-sub-123',
  email: 'tester@example.com',
  email_verified: true,
  exp: Math.floor(Date.now() / 1000) + 3600,
};

describe('buildAuthUrl', () => {
  it('targets Google with the code-flow params', () => {
    const url = new URL(buildAuthUrl(CONFIG, 'state-abc'));
    const q = url.searchParams;

    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTH_URL);
    expect(q.get('client_id')).toBe(CONFIG.clientId);
    expect(q.get('redirect_uri')).toBe(CONFIG.redirectUri);
    expect(q.get('response_type')).toBe('code');
    expect(q.get('scope')).toBe('openid email');
    expect(q.get('state')).toBe('state-abc');
    expect(q.get('prompt')).toBe('select_account');
  });
});

describe('exchangeCode', () => {
  it('posts the authorization-code grant and returns the id_token', async () => {
    let seenUrl: string | undefined;
    let seenBody: URLSearchParams | undefined;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seenUrl = String(url);
      seenBody = new URLSearchParams(String(init?.body));
      return new Response(JSON.stringify({ id_token: 'tok-1' }), {
        status: 200,
      });
    }) as typeof fetch;

    await expect(exchangeCode(CONFIG, 'code-xyz', fetchImpl)).resolves.toBe(
      'tok-1',
    );

    expect(seenUrl).toBe(GOOGLE_TOKEN_URL);
    expect(seenBody?.get('code')).toBe('code-xyz');
    expect(seenBody?.get('client_id')).toBe(CONFIG.clientId);
    expect(seenBody?.get('client_secret')).toBe('secret-1');
    expect(seenBody?.get('redirect_uri')).toBe(CONFIG.redirectUri);
    expect(seenBody?.get('grant_type')).toBe('authorization_code');
  });

  it('throws with the HTTP status when Google rejects the code', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Bad Request',
        }),
        { status: 400 },
      )) as typeof fetch;

    await expect(exchangeCode(CONFIG, 'bad', fetchImpl)).rejects.toThrow(
      'HTTP 400',
    );
  });

  it('throws when the response carries no id_token', async () => {
    const fetchImpl = (async () =>
      new Response('{}', { status: 200 })) as typeof fetch;

    await expect(exchangeCode(CONFIG, 'c', fetchImpl)).rejects.toThrow(
      'no id_token',
    );
  });
});

describe('verifyIdToken', () => {
  it('extracts the identity from a valid token', () => {
    expect(verifyIdToken(idToken(VALID_PAYLOAD), CONFIG.clientId)).toEqual({
      googleId: 'google-sub-123',
      email: 'tester@example.com',
    });
  });

  it('rejects a token minted for another client', () => {
    expect(() =>
      verifyIdToken(
        idToken({ ...VALID_PAYLOAD, aud: 'other-client' }),
        CONFIG.clientId,
      ),
    ).toThrow('aud mismatch');
  });

  it('rejects an issuer other than Google', () => {
    expect(() =>
      verifyIdToken(
        idToken({ ...VALID_PAYLOAD, iss: 'https://evil.example' }),
        CONFIG.clientId,
      ),
    ).toThrow('iss mismatch');
  });

  it('rejects an expired token', () => {
    expect(() =>
      verifyIdToken(
        idToken({ ...VALID_PAYLOAD, exp: Math.floor(Date.now() / 1000) - 10 }),
        CONFIG.clientId,
      ),
    ).toThrow('expired');
  });

  it('rejects an unverified or missing email, and a missing sub', () => {
    expect(() =>
      verifyIdToken(
        idToken({ ...VALID_PAYLOAD, email_verified: false }),
        CONFIG.clientId,
      ),
    ).toThrow('email is not verified');
    expect(() =>
      verifyIdToken(idToken({ ...VALID_PAYLOAD, email: '' }), CONFIG.clientId),
    ).toThrow('email is not verified');
    const { sub: _sub, ...withoutSub } = VALID_PAYLOAD;
    expect(() => verifyIdToken(idToken(withoutSub), CONFIG.clientId)).toThrow(
      'missing sub',
    );
  });

  it('rejects malformed tokens', () => {
    expect(() => verifyIdToken('two-parts', CONFIG.clientId)).toThrow(
      'malformed id_token',
    );
    expect(() => verifyIdToken('a.@@@.c', CONFIG.clientId)).toThrow(
      'not valid JSON',
    );
  });
});

describe('realGoogleOauth', () => {
  it('wires exchange and verification end to end', async () => {
    const oauth = realGoogleOauth(
      CONFIG,
      (async () =>
        new Response(JSON.stringify({ id_token: idToken(VALID_PAYLOAD) }), {
          status: 200,
        })) as typeof fetch,
    );

    const identity = await oauth.exchangeCodeForIdentity('code-1');
    expect(identity).toEqual({
      googleId: 'google-sub-123',
      email: 'tester@example.com',
    });
    expect(oauth.buildAuthUrl('s')).toContain(GOOGLE_AUTH_URL);
  });
});
