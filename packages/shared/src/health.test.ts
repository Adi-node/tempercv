import { describe, expect, it } from 'vitest';
import { HealthResponseSchema } from './health';

describe('HealthResponseSchema', () => {
  it('accepts a well-formed health payload', () => {
    const parsed = HealthResponseSchema.parse({
      status: 'ok',
      service: 'tempercv-api',
      time: new Date().toISOString(),
    });

    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('tempercv-api');
  });

  it('rejects a payload whose status is not "ok"', () => {
    const bad = {
      status: 'down',
      service: 'tempercv-api',
      time: new Date().toISOString(),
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
