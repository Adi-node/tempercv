import { describe, expect, it } from 'vitest';
import { DbHealthSchema, HealthResponseSchema } from './health';

describe('HealthResponseSchema', () => {
  it('accepts a well-formed health payload', () => {
    const parsed = HealthResponseSchema.parse({
      status: 'ok',
      service: 'tempercv-api',
      time: new Date().toISOString(),
    });

    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('tempercv-api');
    expect(parsed.db).toBeUndefined();
  });

  it('accepts a payload that also reports a healthy database (P1.2)', () => {
    const parsed = HealthResponseSchema.parse({
      status: 'ok',
      service: 'tempercv-api',
      time: new Date().toISOString(),
      db: { status: 'up', migrations: 1 },
    });

    expect(parsed.db?.status).toBe('up');
    expect(parsed.db?.migrations).toBe(1);
  });

  it('accepts a down database with an error message', () => {
    const parsed = HealthResponseSchema.parse({
      status: 'ok',
      service: 'tempercv-api',
      time: new Date().toISOString(),
      db: { status: 'down', error: 'ECONNREFUSED' },
    });

    expect(parsed.db?.status).toBe('down');
  });

  it('rejects a payload whose status is not "ok"', () => {
    const bad = {
      status: 'down',
      service: 'tempercv-api',
      time: new Date().toISOString(),
    };

    expect(() => HealthResponseSchema.parse(bad)).toThrow();
  });

  it('rejects a db section with an unknown status', () => {
    const bad = {
      status: 'ok',
      service: 'tempercv-api',
      time: new Date().toISOString(),
      db: { status: 'maybe' },
    };

    expect(() => HealthResponseSchema.parse(bad)).toThrow();
  });

  it('rejects a payload whose time is not an ISO datetime', () => {
    const bad = {
      status: 'ok',
      service: 'tempercv-api',
      time: 'yesterday',
    };

    expect(() => HealthResponseSchema.parse(bad)).toThrow();
  });
});

describe('DbHealthSchema', () => {
  it('requires an integer migration count when present', () => {
    expect(() =>
      DbHealthSchema.parse({ status: 'up', migrations: 1.5 }),
    ).toThrow();
    expect(() =>
      DbHealthSchema.parse({ status: 'up', migrations: 2 }),
    ).not.toThrow();
  });
});
