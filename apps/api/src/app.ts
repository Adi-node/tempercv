import { HealthResponseSchema } from '@tempercv/shared';
import express, { type Express, type Request, type Response } from 'express';

/**
 * App factory, separate from the listener so tests can exercise routes
 * without binding a port.
 */
export function createApp(): Express {
  const app = express();

  // P1.1 scaffold endpoint. Later steps add /api routes; the web dev server
  // proxies /health here (see apps/web/vite.config.ts).
  app.get('/health', (_req: Request, res: Response) => {
    res.json(
      HealthResponseSchema.parse({
        status: 'ok',
        service: 'tempercv-api',
        time: new Date().toISOString(),
      }),
    );
  });

  return app;
}
