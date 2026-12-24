import { HealthResponseSchema } from '@tempercv/shared';
import express, { type Express, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { type AuthMount, createAuthRouter } from './auth/routes';
import { getDbHealth } from './db/health';
import { createEvidenceRouter, type EvidenceMount } from './evidence/routes';
import { createImproveRouter, type ImproveMount } from './improve/routes';
import { createResumesRouter, type ResumesMount } from './resumes/routes';
import { createRoastRouter, type RoastMount } from './roast/routes';
import { createVersionsRouter, type VersionsMount } from './versions/routes';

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
 * P2.8: pass a RoastMount to wire the roast start, report, progress SSE
 * and tone routes at /api/resumes/:id/roast*; omit it and none mount.
 * P3.1: pass a VersionsMount to wire the editor's version routes.
 * P3.3: pass an ImproveMount to wire the bullet suggestion routes.
 */
export function createApp(
  db?: Pool,
  auth?: AuthMount,
  resumes?: ResumesMount,
  evidence?: EvidenceMount,
  roast?: RoastMount,
  editor?: VersionsMount,
  improve?: ImproveMount,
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

  if (roast) {
    // Same fall-through pattern: '/:id/roast*' reaches only this router.
    app.use('/api/resumes', createRoastRouter(roast));
  }

  if (editor) {
    // P3.1: '/:id/versions*' reaches only this router.
    app.use('/api/resumes', createVersionsRouter(editor));
  }

  if (improve) {
    // P3.3: '/:id/versions/:versionId/suggestion*' reaches only this router.
    app.use('/api/resumes', createImproveRouter(improve));
  }

  return app;
}
