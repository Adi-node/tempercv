import type { Pool } from 'pg';

/**
 * P1.5 — the one daily counter shared by all users (blueprint: "one daily
 * counter shared by all users, starting at a conservative 500 requests").
 * Counted per provider REQUEST, including failed attempts — a 429 was
 * answered by the provider, so it consumed our quota window. The pg
 * implementation is a single atomic upsert, so concurrent workers can
 * never double-count or race. Live DB behavior is proven by the smoke run
 * (the P1.2 test convention); unit tests use the memory implementation.
 */

export interface LlmDailyCounter {
  /** Atomically increments today's count and returns the new total. */
  increment(): Promise<number>;
}

export function pgLlmDailyCounter(db: Pool): LlmDailyCounter {
  return {
    async increment(): Promise<number> {
      const { rows } = await db.query<{ requests: number }>(
        `insert into llm_daily_usage (day, requests)
         values (CURRENT_DATE, 1)
         on conflict (day) do update set requests = llm_daily_usage.requests + 1
         returning requests`,
      );
      return Number(rows[0].requests);
    },
  };
}

export function memoryLlmDailyCounter(): LlmDailyCounter {
  let today = '';
  let count = 0;
  return {
    async increment(): Promise<number> {
      const day = new Date().toISOString().slice(0, 10);
      if (day !== today) {
        today = day;
        count = 0;
      }
      count += 1;
      return count;
    },
  };
}
