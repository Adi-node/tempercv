import { HealthResponseSchema } from '@tempercv/shared';
import express, { type Express, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { type AuthMount, createAuthRouter } from './auth/routes';
import { getDbHealth } from './db/health';
import { createEvidenceRouter, type EvidenceMount } from './evidence/routes';
import { createResumesRouter, type ResumesMount } from './resumes/routes';

/**
 * App factory, separate from the listener so tests can exercise routes
 * without binding a port. P1.2: pass a `pg` Pool to report Postgres state
 * on /health; omit it (tests) and the payload has no `db` section.
 * P1.3: pass an AuthMount to wire Google sign-in at /api/auth; omit it and
 * the auth routes are not mounted at all.
 * P1.4: pass a ResumesMount to wire the protected upload at POST
 * /api/resumes; omit it (auth-less tests) and it is not mounted.
 * P1.6: pass an EvidenceMount to wire the evidence read path, refresh and
 * SSE progress at /api/resumes/:id/evidence*; omit it and none mount.
 */
export function createApp(
  db?: Pool,
  auth?: AuthMount,
  resumes?: ResumesMount,
  evidence?: EvidenceMount,
): Express {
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

  if (auth) {
    app.use('/api/auth', createAuthRouter(auth));
  }

  if (resumes) {
    app.use('/api/resumes', createResumesRouter(resumes));
  }

  if (evidence) {
    // Mounted after the resumes router: its '/:id' route matches exactly
    // one segment, so '/:id/evidence*' falls through to this router.
    app.use('/api/resumes', createEvidenceRouter(evidence));
  }

  return app;
}
