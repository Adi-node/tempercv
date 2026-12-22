import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAiSdkLlmClient,
  dailyLimitFromEnv,
  type LlmClientConfig,
} from './client';
import type { LlmDailyCounter } from './counter';
import {
  LlmCapacityError,
  LlmInvalidOutputError,
  LlmNotConfiguredError,
} from './errors';

/**
 * Drives the REAL ai SDK with an injected fetch: the provider package,
 * request building, response parsing and error mapping all run for real;
 * only the HTTP hop is fake. The 429 behavior (backoff + transient, so
 * pg-boss retries) is proven here at the unit level; the live run proves
 * it against a mock endpoint.
 */

const ANSWER_SCHEMA = z.object({ answer: z.string() });
const VALID_OBJECT = { answer: 'structured' };

function googleBody(text: string): string {
  return JSON.stringify({
    candidates: [
      {
        content: { parts: [{ text }], role: 'model' },
        finishReason: 'STOP',
      },
    ],
  });
}

interface FetchCall {
  url: string;
}

/**
 * A fetch that routes every call to a scripted list of Google responses:
 * a number is an HTTP status (429 = rate limited), a string is the text
 * part of a successful generateContent response.
 */
function fakeFetch(routes: Array<number | string>): {
  fetch: typeof globalThis.fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  let idx = 0;
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push({ url });
    const route = routes[Math.min(idx, routes.length - 1)];
    idx += 1;
    if (typeof route === 'number') {
      return new Response(
        JSON.stringify({
          error: {
            code: route,
            message: 'mock error',
            status: 'MOCK',
          },
        }),
        {
          status: route,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    return new Response(googleBody(route), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, calls };
}

function baseConfig(
  fetch: typeof globalThis.fetch,
  counter: LlmDailyCounter = memoryCounter(),
): LlmClientConfig {
  return {
    googleApiKey: 'google-test-key',
    googleBaseUrl: 'http://google.test/v1beta',
    dailyLimit: 500,
    counter,
    fetch,
    pacerDeps: { now: () => 0, sleep: async () => {} },
  };
}

function memoryCounter(start = 0): LlmDailyCounter & { value: () => number } {
  let n = start;
  return {
    increment: async () => {
      n += 1;
      return n;
    },
    value: () => n,
  };
}

const SYSTEM = 'You are a test extractor.';
const USER = 'Extract data from: the weather is fine.';

describe('createAiSdkLlmClient through the real ai SDK', () => {
  it('calls Google, parses and returns the Zod-valid object', async () => {
    const { fetch, calls } = fakeFetch([JSON.stringify(VALID_OBJECT)]);
    const counter = memoryCounter();
    const client = createAiSdkLlmClient(baseConfig(fetch, counter));

    const out = await client.generate({
      kind: 'test',
      schema: ANSWER_SCHEMA,
      system: SYSTEM,
      user: USER,
    });

    expect(out).toEqual(VALID_OBJECT);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('google.test');
    expect(calls[0].url).toContain(':generateContent');
    expect(counter.value()).toBe(1);
  });

  it('a forced 429 backs off and propagates as transient (no fallback)', async () => {
    const { fetch, calls } = fakeFetch([429]);
    const client = createAiSdkLlmClient(baseConfig(fetch));

    // Transient by design: the pacer noted the 429 (unit-tested there)
    // and pg-boss retries the job with backoff.
    await expect(
      client.generate({
        kind: 'test',
        schema: ANSWER_SCHEMA,
        system: SYSTEM,
        user: USER,
      }),
    ).rejects.toMatchObject({ statusCode: 429 });
    expect(calls).toHaveLength(1);
  });

  it('retries ONCE on schema-invalid output, then succeeds', async () => {
    const { fetch, calls } = fakeFetch([
      'not json at all',
      JSON.stringify(VALID_OBJECT),
    ]);
    const client = createAiSdkLlmClient(baseConfig(fetch));

    const out = await client.generate({
      kind: 'test',
      schema: ANSWER_SCHEMA,
      system: SYSTEM,
      user: USER,
    });

    expect(out).toEqual(VALID_OBJECT);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.url.includes('google.test'))).toBe(true);
  });

  it('gives up permanently after the second invalid output', async () => {
    const { fetch, calls } = fakeFetch(['garbage one', 'garbage two']);
    const client = createAiSdkLlmClient(baseConfig(fetch));

    await expect(
      client.generate({
        kind: 'test',
        schema: ANSWER_SCHEMA,
        system: SYSTEM,
        user: USER,
      }),
    ).rejects.toBeInstanceOf(LlmInvalidOutputError);
    expect(calls).toHaveLength(2);
  });

  it('refuses to send when the outgoing prompt contains contact patterns', async () => {
    const { fetch, calls } = fakeFetch([JSON.stringify(VALID_OBJECT)]);
    const client = createAiSdkLlmClient(baseConfig(fetch));

    await expect(
      client.generate({
        kind: 'test',
        schema: ANSWER_SCHEMA,
        system: SYSTEM,
        user: 'Reach me at someone@example.com for details.',
      }),
    ).rejects.toThrow(/contact scan/u);
    // Nothing left the process.
    expect(calls).toHaveLength(0);
  });

  it('logs the contact-scan counts on every clean call', async () => {
    const { fetch } = fakeFetch([JSON.stringify(VALID_OBJECT)]);
    const lines: string[] = [];
    const client = createAiSdkLlmClient({
      ...baseConfig(fetch),
      log: (line) => lines.push(line),
    });

    await client.generate({
      kind: 'test',
      schema: ANSWER_SCHEMA,
      system: SYSTEM,
      user: USER,
    });

    expect(
      lines.some((l) =>
        /contact-scan clean \(email=0 phone=0 url=0\)/u.test(l),
      ),
    ).toBe(true);
  });

  it('throws the permanent capacity error over the shared daily limit', async () => {
    const { fetch, calls } = fakeFetch([JSON.stringify(VALID_OBJECT)]);
    const exhausted: LlmDailyCounter = { increment: async () => 501 };
    const client = createAiSdkLlmClient({
      ...baseConfig(fetch, exhausted),
      dailyLimit: 500,
    });

    await expect(
      client.generate({
        kind: 'test',
        schema: ANSWER_SCHEMA,
        system: SYSTEM,
        user: USER,
      }),
    ).rejects.toBeInstanceOf(LlmCapacityError);
    expect(calls).toHaveLength(0);
  });

  it('is not configured without a Google key', async () => {
    const { fetch } = fakeFetch([JSON.stringify(VALID_OBJECT)]);
    const client = createAiSdkLlmClient({
      ...baseConfig(fetch),
      googleApiKey: undefined,
    });

    await expect(
      client.generate({
        kind: 'test',
        schema: ANSWER_SCHEMA,
        system: SYSTEM,
        user: USER,
      }),
    ).rejects.toBeInstanceOf(LlmNotConfiguredError);
  });

  it('counts a validation retry against the daily budget too', async () => {
    const { fetch } = fakeFetch(['junk', JSON.stringify(VALID_OBJECT)]);
    const counter = memoryCounter();
    const client = createAiSdkLlmClient(baseConfig(fetch, counter));

    await client.generate({
      kind: 'test',
      schema: ANSWER_SCHEMA,
      system: SYSTEM,
      user: USER,
    });

    expect(counter.value()).toBe(2);
  });
});

describe('dailyLimitFromEnv', () => {
  // P1.8 review: a typo like `5OO` must fail loudly — Number('5OO') is
  // NaN and `count > NaN` is always false, which would silently switch
  // off the shared free-tier ceiling.
  it('uses the default when unset or empty', () => {
    expect(dailyLimitFromEnv({})).toBe(500);
    expect(dailyLimitFromEnv({ LLM_DAILY_LIMIT: '' })).toBe(500);
  });

  it('accepts a positive whole number', () => {
    expect(dailyLimitFromEnv({ LLM_DAILY_LIMIT: '300' })).toBe(300);
    expect(dailyLimitFromEnv({ LLM_DAILY_LIMIT: '1' })).toBe(1);
  });

  it('throws on anything that would disable the ceiling', () => {
    expect(() => dailyLimitFromEnv({ LLM_DAILY_LIMIT: '5OO' })).toThrow(
      /LLM_DAILY_LIMIT/,
    );
    expect(() => dailyLimitFromEnv({ LLM_DAILY_LIMIT: '0' })).toThrow();
    expect(() => dailyLimitFromEnv({ LLM_DAILY_LIMIT: '-5' })).toThrow();
    expect(() => dailyLimitFromEnv({ LLM_DAILY_LIMIT: '2.5' })).toThrow();
    expect(() => dailyLimitFromEnv({ LLM_DAILY_LIMIT: 'lots' })).toThrow();
  });
});
