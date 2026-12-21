import { describe, expect, it } from 'vitest';
import { LogoutResponseSchema, MeResponseSchema } from './auth';

const ID = '0f0e8d9c-4b1a-4a2b-9c3d-2e4f5a6b7c8d';

describe('MeResponseSchema', () => {
  it('accepts a users-row identity', () => {
    const parsed = MeResponseSchema.parse({
      user: { id: ID, email: 'tester@example.com' },
    });

    expect(parsed.user).toEqual({ id: ID, email: 'tester@example.com' });
  });

  it('rejects a non-uuid id, a bad email and a missing user', () => {
    expect(() =>
      MeResponseSchema.parse({
        user: { id: 'not-a-uuid', email: 'tester@example.com' },
      }),
    ).toThrow();
    expect(() =>
      MeResponseSchema.parse({
        user: { id: ID, email: 'not-an-email' },
      }),
    ).toThrow();
    expect(() => MeResponseSchema.parse({})).toThrow();
  });
});

describe('LogoutResponseSchema', () => {
  it('accepts only ok: true', () => {
    expect(LogoutResponseSchema.parse({ ok: true })).toEqual({ ok: true });
    expect(() => LogoutResponseSchema.parse({ ok: false })).toThrow();
  });
});
