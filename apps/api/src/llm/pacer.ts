/**
 * P1.5 — the per-provider request pacer: the "at most 8 requests per
 * minute to Google" half of the global LLM throttle (blueprint, free-tier
 * rules). pg-boss is the other half: it persists and retries the jobs;
 * this code spaces the actual HTTP calls.
 *
 * `nextDelayMs` is the pure decision (unit-tested with a fake clock);
 * `ProviderPacer` is the thin async shell around it. A 429 pauses the
 * provider exponentially (note429), resetting on the first success.
 */

export interface RateWindow {
  capacity: number;
  windowMs: number;
}

/** Sliding-window decision: how long must we wait before the next call? */
export function nextDelayMs(
  now: number,
  recentCallTimes: number[],
  win: RateWindow,
  pausedUntil: number,
): number {
  if (pausedUntil > now) {
    return pausedUntil - now;
  }
  const cutoff = now - win.windowMs;
  let oldest = -1;
  let within = 0;
  for (const t of recentCallTimes) {
    if (t > cutoff) {
      within += 1;
      if (oldest === -1) {
        oldest = t;
      }
    }
  }
  if (within < win.capacity) {
    return 0;
  }
  return Math.max(0, oldest + win.windowMs - now);
}

export interface PacerDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemPacerDeps: PacerDeps = {
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

export interface BackoffConfig {
  baseMs: number;
  maxMs: number;
}

/**
 * Blueprint: "at most 8 requests per minute to Google … exponential
 * backoff". 429s pause the provider exponentially (note429), resetting
 * on the first success. (The Mistral window left with the Mistral
 * fallback — user decision 2026-12-22, see plan.md's build log.)
 */
export const GOOGLE_WINDOW: RateWindow = { capacity: 8, windowMs: 60_000 };
export const GOOGLE_BACKOFF: BackoffConfig = {
  baseMs: 15_000,
  maxMs: 5 * 60_000,
};

export class ProviderPacer {
  private hits: number[] = [];
  private pausedUntil = 0;
  private consecutive429 = 0;

  constructor(
    private readonly win: RateWindow,
    private readonly backoff: BackoffConfig,
    private readonly deps: PacerDeps = systemPacerDeps,
  ) {}

  /** Wait until a request slot is free, then record it. */
  async acquire(): Promise<void> {
    for (;;) {
      const now = this.deps.now();
      const delay = nextDelayMs(now, this.hits, this.win, this.pausedUntil);
      if (delay <= 0) {
        this.hits = this.hits.filter((t) => t > now - this.win.windowMs);
        this.hits.push(now);
        return;
      }
      await this.deps.sleep(delay);
    }
  }

  /** A 429: pause this provider, exponentially longer each time. */
  note429(): void {
    const now = this.deps.now();
    const pause = Math.min(
      this.backoff.maxMs,
      this.backoff.baseMs * 2 ** this.consecutive429,
    );
    this.pausedUntil = Math.max(this.pausedUntil, now + pause);
    this.consecutive429 += 1;
  }

  noteSuccess(): void {
    this.consecutive429 = 0;
  }
}
