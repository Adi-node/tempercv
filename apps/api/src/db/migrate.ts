import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { loadRepoEnv } from '../env';
import { createDbPool } from './pool';

const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../migrations', import.meta.url),
);

/** Migration id = filename without `.sql`, e.g. `0001_init`. */
export function migrationId(filename: string): string {
  return filename.replace(/\.sql$/, '');
}

/** Basenames of the `.sql` files in `dir`, in apply order (lexicographic). */
export function listMigrationFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

/**
 * Files whose id is not in `applied`, in order. Pure — unit-tested in
 * migrate.test.ts; the DB-touching half is proven by running the real thing.
 */
export function pendingMigrations(
  applied: ReadonlySet<string>,
  filenames: readonly string[],
): string[] {
  return filenames.filter((f) => !applied.has(migrationId(f)));
}

/**
 * Forward-only migration runner: applies pending `migrations/*.sql` files in
 * order, each inside its own transaction, recording ids in schema_migrations.
 * Returns the ids applied by this call (empty when already up to date).
 */
export async function runMigrations(pool: Pool): Promise<string[]> {
  await pool.query(`
    create table if not exists schema_migrations (
      id text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const { rows } = await pool.query('select id from schema_migrations');
  const applied = new Set<string>(rows.map((row: { id: string }) => row.id));

  const appliedNow: string[] = [];
  for (const file of pendingMigrations(
    applied,
    listMigrationFiles(MIGRATIONS_DIR),
  )) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (id) values ($1)', [
        migrationId(file),
      ]);
      await client.query('commit');
      appliedNow.push(migrationId(file));
    } catch (err) {
      await client.query('rollback');
      throw new Error(
        `migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      client.release();
    }
  }
  return appliedNow;
}

async function main(): Promise<void> {
  // The repo-root .env is documented as read by the API (see .env.example).
  loadRepoEnv();
  const pool = createDbPool();
  try {
    const applied = await runMigrations(pool);
    if (applied.length === 0) {
      console.log('migrations: up to date');
    } else {
      for (const id of applied) {
        console.log(`migrations: applied ${id}`);
      }
    }
  } catch (err) {
    console.error(
      `migrations: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

// Run only when executed directly (tsx), never when imported by tests.
const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  void main();
}
