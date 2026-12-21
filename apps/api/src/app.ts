import { HealthResponseSchema } from '@tempercv/shared';
import express, { type Express, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { getDbHealth } from './db/health';

/**
 * App factory, separate from the listener so tests can exercise routes
 * without binding a port. P1.2: pass a `pg` Pool to report Postgres state
 * on /health; omit it (tests) and the payload has no `db` section.
 */
export function createApp(db?: Pool): Express {
  const app = express();

  // P1.1 scaffold endpoint, now also the P1.2 DB smoke check. Later steps
  // add /api routes; the web dev server proxies /health here
  // (see apps/web/vite.config.ts).
  app.get('/health', async (_req: Request, res: Response) => {
    const dbHealth = db ? await getDbHealth(db) : undefined;
    res.json(
      HealthResponseSchema.parse({
        status: 'ok',
        service: 'tempercv-api',
        time: new Date().toISOString(),
        db: dbHealth,
      }),
    );
  });

  return app;
}
