import { APICallError } from 'ai';
import type { LlmCallRequest, LlmClient } from './client';

/**
 * Blueprint: "A forced 429 backs off, retries … then fails honestly."
 * Queue jobs get that from pg-boss; the roast engine runs in-process, so
 * it needs its own bounded retry. Only errors the provider marks as
 * retryable (429, 5xx) are tried again — the client's pacer adds the
 * exponential 429 pause, and every attempt still counts against the day.
 */
export const RETRY_DELAYS_MS = [2_000, 10_000] as const;

export function withTransientRetry(
  llm: LlmClient,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): LlmClient {
  return {
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      for (let attempt = 0; ; attempt++) {
        try {
          return await llm.generate(req);
        } catch (err) {
          const delay = RETRY_DELAYS_MS[attempt];
          const transient = APICallError.isInstance(err) && err.isRetryable;
          if (!transient || delay === undefined) throw err;
          await sleep(delay);
        }
      }
    },
  };
}
