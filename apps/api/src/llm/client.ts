import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { scanForContactDetails } from '@tempercv/shared';
import {
  APICallError,
  generateObject,
  type LanguageModel,
  NoObjectGeneratedError,
} from 'ai';
import type { z } from 'zod';
import type { LlmDailyCounter } from './counter';
import {
  LlmCapacityError,
  LlmInvalidOutputError,
  LlmNotConfiguredError,
} from './errors';
import {
  GOOGLE_BACKOFF,
  GOOGLE_WINDOW,
  type PacerDeps,
  ProviderPacer,
} from './pacer';

/**
 * P1.5 — the one throttled LLM client every AI call goes through.
 *
 * Blueprint (models): "The Vercel AI SDK calls gemini-3.5-flash-lite
 * directly as the primary." The blueprint's second half — Mistral's free
 * tier as the 429 fallback — was REMOVED by the user's decision of
 * 2026-12-22: Mistral discontinued free API usage (live check: HTTP 402
 * billing_no_api_budget_configured), so the fallback premise no longer
 * exists. A Google 429 is now handled the honest way: the pacer backs off
 * exponentially and the error is transient — pg-boss retries it, and the
 * dead-letter path reports failure. See plan.md's build log.
 *
 * House rules implemented here:
 *   - maxRetries: 0 on the SDK — WE own the retry policy: one retry on
 *     schema-invalid output (golden rule 4), backoff on 429.
 *   - the shared daily counter is checked and incremented per provider
 *     REQUEST; over the limit is a permanent LlmCapacityError.
 *   - every outgoing prompt passes the contact scan and is refused if it
 *     contains any email/phone/URL pattern — "Masked before any LLM call"
 *     enforced structurally. The scan counts (never content) are logged:
 *     that log line is the proof that no contact reached a prompt.
 */

/** Blueprint-locked model. */
export const GOOGLE_MODEL_ID = 'gemini-3.5-flash-lite';

/** Blueprint: "starting at a conservative 500 requests". */
export const DEFAULT_DAILY_LIMIT = 500;

export interface LlmCallRequest<T> {
  /** Call kind for logs and job kinds, e.g. 'profile'. */
  kind: string;
  schema: z.ZodType<T>;
  system: string;
  /** The data message — already masked and marker-wrapped by the caller. */
  user: string;
  temperature?: number;
  signal?: AbortSignal;
}

export interface LlmClient {
  generate<T>(req: LlmCallRequest<T>): Promise<T>;
}

export interface LlmClientConfig {
  googleApiKey?: string;
  /** Dev-only override, e.g. pointing at a local 429 mock. */
  googleBaseUrl?: string;
  dailyLimit: number;
  counter: LlmDailyCounter;
  /** Injectable for tests. */
  fetch?: typeof globalThis.fetch;
  pacerDeps?: PacerDeps;
  log?: (line: string) => void;
}

/**
 * The shared daily ceiling ("one daily counter shared by all users, starting
 * at a conservative 500"). A typo like `5OO` must not turn into NaN —
 * `count > NaN` is always false, which would silently disable the ceiling —
 * so a set-but-invalid value fails loudly at boot instead.
 */
export function dailyLimitFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.LLM_DAILY_LIMIT;
  if (raw === undefined || raw === '') {
    return DEFAULT_DAILY_LIMIT;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(
      `LLM_DAILY_LIMIT must be a positive whole number, got "${raw}" — ` +
        'the shared free-tier ceiling cannot be allowed to silently switch off',
    );
  }
  return n;
}

export function llmEnvConfig(
  env: NodeJS.ProcessEnv = process.env,
): Pick<LlmClientConfig, 'googleApiKey' | 'googleBaseUrl' | 'dailyLimit'> {
  return {
    // GEMINI_API_KEY is what AI Studio hands out; the SDK's own default
    // name wins if the user set both.
    googleApiKey:
      env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GEMINI_API_KEY ?? undefined,
    googleBaseUrl: env.GOOGLE_LLM_BASE_URL ?? undefined,
    dailyLimit: dailyLimitFromEnv(env),
  };
}

function isRateLimited(err: unknown): boolean {
  return APICallError.isInstance(err) && err.statusCode === 429;
}

function isInvalidOutput(err: unknown): boolean {
  return NoObjectGeneratedError.isInstance(err);
}

export function createAiSdkLlmClient(cfg: LlmClientConfig): LlmClient {
  const log = cfg.log ?? ((line: string) => console.log(line));

  const google = cfg.googleApiKey
    ? createGoogleGenerativeAI({
        apiKey: cfg.googleApiKey,
        baseURL: cfg.googleBaseUrl,
        fetch: cfg.fetch,
      })(GOOGLE_MODEL_ID)
    : null;

  const pacer = new ProviderPacer(GOOGLE_WINDOW, GOOGLE_BACKOFF, cfg.pacerDeps);

  /** One provider HTTP request: counter, pacer, generateObject. */
  async function attempt<T>(
    model: LanguageModel,
    req: LlmCallRequest<T>,
  ): Promise<T> {
    const count = await cfg.counter.increment();
    if (count > cfg.dailyLimit) {
      throw new LlmCapacityError(count, cfg.dailyLimit);
    }
    await pacer.acquire();
    const { object } = await generateObject({
      model,
      schema: req.schema,
      system: req.system,
      prompt: req.user,
      temperature: req.temperature ?? 0,
      maxRetries: 0,
      abortSignal: req.signal,
    });
    log(`llm: ${req.kind} ok via google (daily ${count}/${cfg.dailyLimit})`);
    // The SDK already validated `object` against req.schema; the cast
    // only carries the inference our ZodType<T> parameter hides.
    return object as T;
  }

  return {
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      if (!google) {
        throw new LlmNotConfiguredError(
          'The LLM is not configured — set GEMINI_API_KEY (Google AI Studio) in .env (see .env.example)',
        );
      }

      // The structural privacy gate. Counts only — content never logged.
      const scan = scanForContactDetails(`${req.system}\n\n${req.user}`);
      if (scan.emails + scan.phones + scan.urls > 0) {
        throw new Error(
          `llm: outgoing ${req.kind} prompt failed the contact scan ` +
            `(email=${scan.emails} phone=${scan.phones} url=${scan.urls}) — refusing to send`,
        );
      }
      log(
        `llm: ${req.kind} contact-scan clean (email=${scan.emails} phone=${scan.phones} url=${scan.urls})`,
      );

      // One retry on schema-invalid output (golden rule 4).
      try {
        const out = await attempt(google, req);
        pacer.noteSuccess();
        return out;
      } catch (err) {
        if (!isInvalidOutput(err)) {
          if (isRateLimited(err)) {
            // No fallback exists (Mistral removed, see the module
            // comment): a 429 is transient. Back off, let pg-boss retry.
            pacer.note429();
            log(`llm: ${req.kind} google 429 — backing off, will retry`);
          }
          throw err;
        }
        log(`llm: ${req.kind} invalid output from google, retrying once`);
        try {
          const out = await attempt(google, req);
          pacer.noteSuccess();
          return out;
        } catch (retryErr) {
          if (isInvalidOutput(retryErr)) {
            throw new LlmInvalidOutputError(retryErr);
          }
          if (isRateLimited(retryErr)) {
            pacer.note429();
            log(`llm: ${req.kind} google 429 — backing off, will retry`);
          }
          throw retryErr;
        }
      }
    },
  };
}
