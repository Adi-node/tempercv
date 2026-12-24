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
  /** P3.3 — the same pair for Improver suggestions, plus the day's count. */
  consumeSuggestion(
    userId: string,
    day: string,
    limit: number,
  ): Promise<{ allowed: boolean; used: number }>;
  refundSuggestion(userId: string, day: string): Promise<void>;
  suggestionsUsed(userId: string, day: string): Promise<number>;
}

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function pgUsageStore(db: Pool): UsageStore {
  // Column names come from this union only, never from input.
  type Column = 'roasts' | 'improver_suggestions';

  const used = async (column: Column, userId: string, day: string) => {
    const { rows } = await db.query<{ used: number }>(
      `select ${column} as used from usage_counters
       where user_id = $1 and day = $2::date`,
      [userId, day],
    );
    return rows[0]?.used ?? 0;
  };
  // Insert-or-increment, guarded: the DO UPDATE only fires below the
  // limit, so a full day returns no row.
  const consume = async (
    column: Column,
    userId: string,
    day: string,
    limit: number,
  ) => {
    const { rows } = await db.query<{ used: number }>(
      `insert into usage_counters (user_id, day, ${column})
       select $1, $2::date, 1 where $3 > 0
       on conflict (user_id, day) do update
         set ${column} = usage_counters.${column} + 1
         where usage_counters.${column} < $3
       returning ${column} as used`,
      [userId, day, limit],
    );
    if (rows.length === 1) {
      return { allowed: true, used: rows[0].used };
    }
    return { allowed: false, used: await used(column, userId, day) };
  };
  const refund = async (column: Column, userId: string, day: string) => {
    await db.query(
      `update usage_counters set ${column} = greatest(${column} - 1, 0)
       where user_id = $1 and day = $2::date`,
      [userId, day],
    );
  };

  return {
    consumeRoast: (userId, day, limit) => consume('roasts', userId, day, limit),
    refundRoast: (userId, day) => refund('roasts', userId, day),
    consumeSuggestion: (userId, day, limit) =>
      consume('improver_suggestions', userId, day, limit),
    refundSuggestion: (userId, day) =>
      refund('improver_suggestions', userId, day),
    suggestionsUsed: (userId, day) => used('improver_suggestions', userId, day),
  };
}

export function memoryUsageStore(): UsageStore & {
  counts: Map<string, number>;
  suggestionCounts: Map<string, number>;
} {
  const counts = new Map<string, number>();
  const suggestionCounts = new Map<string, number>();
  const consume = (
    map: Map<string, number>,
    key: string,
    limit: number,
  ): { allowed: boolean; used: number } => {
    const used = map.get(key) ?? 0;
    if (used >= limit) return { allowed: false, used };
    map.set(key, used + 1);
    return { allowed: true, used: used + 1 };
  };
  const refund = (map: Map<string, number>, key: string): void => {
    map.set(key, Math.max((map.get(key) ?? 0) - 1, 0));
  };
  return {
    counts,
    suggestionCounts,
    async consumeRoast(userId, day, limit) {
      return consume(counts, `${userId}|${day}`, limit);
    },
    async refundRoast(userId, day) {
      refund(counts, `${userId}|${day}`);
    },
    async consumeSuggestion(userId, day, limit) {
      return consume(suggestionCounts, `${userId}|${day}`, limit);
    },
    async refundSuggestion(userId, day) {
      refund(suggestionCounts, `${userId}|${day}`);
    },
    async suggestionsUsed(userId, day) {
      return suggestionCounts.get(`${userId}|${day}`) ?? 0;
    },
  };
}
