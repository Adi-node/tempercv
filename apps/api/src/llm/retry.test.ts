import { APICallError } from 'ai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { LlmClient } from './client';
import { withTransientRetry } from './retry';

const apiError = (statusCode: number) =>
  new APICallError({
    message: 'x',
    url: 'u',
    requestBodyValues: {},
    statusCode,
  });

function failing(times: number, error: unknown) {
  let calls = 0;
  const llm: LlmClient = {
    async generate<T>(): Promise<T> {
      calls += 1;
      if (calls <= times) throw error;
      return 'ok' as T;
    },
  };
  return { llm, calls: () => calls };
}

const REQ = { kind: 'k', schema: z.string(), system: 's', user: 'u' };
const noSleep = async () => {};

describe('withTransientRetry', () => {
  it('retries a 429 or 503 and returns the answer', async () => {
    for (const status of [429, 503]) {
      const f = failing(2, apiError(status));
      await expect(
        withTransientRetry(f.llm, noSleep).generate(REQ),
      ).resolves.toBe('ok');
      expect(f.calls()).toBe(3);
    }
  });

  it('gives up after two retries', async () => {
    const f = failing(9, apiError(503));
    await expect(
      withTransientRetry(f.llm, noSleep).generate(REQ),
    ).rejects.toThrow();
    expect(f.calls()).toBe(3);
  });

  it('never retries a permanent error', async () => {
    for (const error of [apiError(400), new Error('capacity')]) {
      const f = failing(9, error);
      await expect(
        withTransientRetry(f.llm, noSleep).generate(REQ),
      ).rejects.toThrow();
      expect(f.calls()).toBe(1);
    }
  });
});
