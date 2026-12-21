import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashToken, newToken, tokensEqual } from './session';

describe('newToken', () => {
  it('is a fresh 256-bit base64url token on every call', () => {
    const a = newToken();
    const b = newToken();

    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});

describe('hashToken', () => {
  it('is deterministic sha-256 hex of the token', () => {
    const expected = createHash('sha256').update('abc').digest('hex');

    expect(hashToken('abc')).toBe(expected);
    expect(hashToken('abc')).toHaveLength(64);
  });

  it('separates tokens that differ by one character', () => {
    expect(hashToken('abc')).not.toBe(hashToken('abd'));
  });
});

describe('tokensEqual', () => {
  it('accepts identical values only', () => {
    expect(tokensEqual('same', 'same')).toBe(true);
    expect(tokensEqual('same', 'other')).toBe(false);
    expect(tokensEqual('short', 'longer-value')).toBe(false);
  });
});
