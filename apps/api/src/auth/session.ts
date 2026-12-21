import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Cookie names: the long-lived session and the one-round-trip OAuth state. */
export const SESSION_COOKIE = 'tempercv_session';
export const STATE_COOKIE = 'tempercv_oauth_state';

/** 7 days — the P1.3 session default recorded in plan.md. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Plenty of time to click through Google's consent screen. */
export const STATE_TTL_MS = 10 * 60 * 1000;

/** 256-bit random token, base64url so it survives cookies and URLs. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * The sessions table stores the SHA-256 hash, never the raw cookie token:
 * a database leak cannot be replayed as a login.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Constant-time comparison for the OAuth state round trip. */
export function tokensEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
