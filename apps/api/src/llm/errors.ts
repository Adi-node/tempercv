/**
 * P1.5 — the permanent (non-retryable) LLM failure modes. Anything else an
 * LLM call throws is transient by default: the pg-boss queue retries it
 * with backoff, and the dead-letter handler records the final failure.
 */

/**
 * The shared daily counter is exhausted (blueprint: one counter for all
 * users, default 500). Not worth retrying today — P5.1 turns this into the
 * "AI capacity reached for today" state; P1.5 reports it on the resume.
 */
export class LlmCapacityError extends Error {
  constructor(
    readonly count: number,
    readonly limit: number,
  ) {
    super(`AI capacity reached for today (${count}/${limit} shared requests)`);
    this.name = 'LlmCapacityError';
  }
}

/**
 * The provider returned schema-invalid output twice (golden rule 4: every
 * call is Zod-validated with ONE retry on invalid output). Retrying again
 * immediately would burn quota on the same garbage.
 */
export class LlmInvalidOutputError extends Error {
  constructor(cause: unknown) {
    super(
      `The AI returned an unreadable answer twice: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    this.name = 'LlmInvalidOutputError';
  }
}

/** No provider API key is configured — the .env fix goes in the message. */
export class LlmNotConfiguredError extends Error {
  constructor(hint: string) {
    super(hint);
    this.name = 'LlmNotConfiguredError';
  }
}
