import type { Pool } from 'pg';

/**
 * P2.7 — the per-user daily Roast limit. Blueprint: "Daily limits per
 * user, adjustable later: Roasts 3 … Cached results do not use the
 * limit." The day is the server's UTC date. Consumption is ONE atomic
 * statement (check-and-increment), so two concurrent requests can never
 * both take the last slot.
 */
export const DAILY_ROAST_LIMIT = 3;

export interface UsageStore {
  /** Take one Roast slot for `day` (YYYY-MM-DD). allowed=false at the limit. */
  consumeRoast(
    userId: string,
    day: string,
    limit: number,
  ): Promise<{ allowed: boolean; used: number }>;
  /** Give a slot back — a failed run never burns the user's day. */
  refundRoast(userId: string, day: string): Promise<void>;
}

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function pgUsageStore(db: Pool): UsageStore {
  return {
    async consumeRoast(userId, day, limit) {
      // Insert-or-increment, guarded: the DO UPDATE only fires below
      // the limit, so a full day returns no row.
      const { rows } = await db.query<{ roasts: number }>(
        `insert into usage_counters (user_id, day, roasts)
         select $1, $2::date, 1 where $3 > 0
         on conflict (user_id, day) do update
           set roasts = usage_counters.roasts + 1
           where usage_counters.roasts < $3
         returning roasts`,
        [userId, day, limit],
      );
      if (rows.length === 1) {
        return { allowed: true, used: rows[0].roasts };
      }
      const cur = await db.query<{ roasts: number }>(
        'select roasts from usage_counters where user_id = $1 and day = $2::date',
        [userId, day],
      );
      return { allowed: false, used: cur.rows[0]?.roasts ?? 0 };
    },
    async refundRoast(userId, day) {
      await db.query(
        `update usage_counters set roasts = greatest(roasts - 1, 0)
         where user_id = $1 and day = $2::date`,
        [userId, day],
      );
    },
  };
}

export function memoryUsageStore(): UsageStore & {
  counts: Map<string, number>;
} {
  const counts = new Map<string, number>();
  return {
    counts,
    async consumeRoast(userId, day, limit) {
      const key = `${userId}|${day}`;
      const used = counts.get(key) ?? 0;
      if (used >= limit) return { allowed: false, used };
      counts.set(key, used + 1);
      return { allowed: true, used: used + 1 };
    },
    async refundRoast(userId, day) {
      const key = `${userId}|${day}`;
      counts.set(key, Math.max((counts.get(key) ?? 0) - 1, 0));
    },
  };
}
