import { Pool } from 'pg';

/**
 * Dev default matches docker-compose.yml (P1.2). Override with DATABASE_URL
 * (see .env.example). No ORM anywhere — plain `pg` + SQL (locked stack).
 */
export const DEFAULT_DATABASE_URL =
  'postgres://tempercv:tempercv@localhost:5432/tempercv';

export function createDbPool(
  connectionString: string = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
): Pool {
  const pool = new Pool({ connectionString, max: 10 });
  // Idle-client socket failures (Postgres stopped or restarted) surface as
  // 'error' on the pool; without a listener the whole process dies with it.
  pool.on('error', (err: Error) => {
    console.error(`db pool: ${err.message}`);
  });
  return pool;
}
