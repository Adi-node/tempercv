import { HealthResponseSchema } from '@tempercv/shared';
import type { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app';

/**
 * Minimal stand-in for a pg Pool: enough shape for getDbHealth's single query.
 * Real connectivity is proven by the P1.2 smoke run, not by these tests.
 */
function fakePool(rows: unknown[]): Pool {
  return { query: async () => ({ rows }) } as unknown as Pool;
}

describe('GET /health', () => {
  it('returns 200 with a schema-valid health payload', async () => {
    const res = await request(createApp()).get('/health');

    expect(res.status).toBe(200);
    const health = HealthResponseSchema.parse(res.body);
    expect(health.status).toBe('ok');
    expect(health.service).toBe('tempercv-api');
    expect(health.db).toBeUndefined();
  });

  it('reports the database and migration count when a pool is wired', async () => {
    const res = await request(createApp(fakePool([{ count: 1 }]))).get(
      '/health',
    );

    expect(res.status).toBe(200);
    const health = HealthResponseSchema.parse(res.body);
    expect(health.db?.status).toBe('up');
    expect(health.db?.migrations).toBe(1);
  });

  it('reports a down database instead of failing the request', async () => {
    const broken = {
      query: async () => {
        throw new Error('connection refused');
      },
    } as unknown as Pool;
    const res = await request(createApp(broken)).get('/health');

    expect(res.status).toBe(200);
    const health = HealthResponseSchema.parse(res.body);
    expect(health.db?.status).toBe('down');
    expect(health.db?.error).toContain('connection refused');
  });
});
