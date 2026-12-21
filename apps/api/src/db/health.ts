import type { DbHealth } from '@tempercv/shared';
import { DbHealthSchema } from '@tempercv/shared';
import type { Pool } from 'pg';

/**
 * Node's autoSelectFamily (happy eyeballs) wraps a failed connect in an
 * AggregateError whose message is empty but whose `errors` carry the real
 * reasons (e.g. "connect ECONNREFUSED ::1:5432"). Surface those.
 */
function describeDbError(err: unknown): string {
  if (err instanceof AggregateError) {
    const reasons = err.errors
      .map((e) => (e instanceof Error ? e.message : String(e)))
      .join('; ');
    return reasons ? `${err.name} (${reasons})` : err.name;
  }
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

/**
 * P1.2 smoke: prove the API can query Postgres and report migration state.
 * A missing schema_migrations (fresh DB, migrations not run) reports `down`
 * with the Postgres error — honest, never a crash.
 */
export async function getDbHealth(db: Pool): Promise<DbHealth> {
  try {
    const { rows } = await db.query<{ count: number }>(
      'select count(*)::int as count from schema_migrations',
    );
    return DbHealthSchema.parse({
      status: 'up',
      migrations: rows[0]?.count ?? 0,
    });
  } catch (err) {
    return DbHealthSchema.parse({
      status: 'down',
      error: describeDbError(err),
    });
  }
}
