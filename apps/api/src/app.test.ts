import { HealthResponseSchema } from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app';

describe('GET /health', () => {
  it('returns 200 with a schema-valid health payload', async () => {
    const res = await request(createApp()).get('/health');

    expect(res.status).toBe(200);
    const health = HealthResponseSchema.parse(res.body);
    expect(health.status).toBe('ok');
    expect(health.service).toBe('tempercv-api');
  });
});
