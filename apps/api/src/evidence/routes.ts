import {
  EvidenceResponseSchema,
  type EvidenceSource,
  type EvidenceStatus,
  EvidenceStatusResponseSchema,
} from '@tempercv/shared';
import { type Request, type Response, Router } from 'express';
import { sessionUser } from '../auth/current-user';
import type { AuthStore } from '../auth/store';
import type { ResumesStore } from '../resumes/store';
import type { EvidenceStore } from './store';

/**
 * P1.6 — the evidence read path + progress stream, mounted under
 * /api/resumes (app.ts), consumed by the P1.7 UI:
 *
 *   GET  /:id/evidence          — the evidence view's one call: status
 *                                  map + tagged rows.
 *   POST /:id/evidence/refresh  — the blueprint's ONLY re-fetch path:
 *                                  "Later refreshes happen only when the
 *                                  user clicks Refresh evidence, never on
 *                                  a schedule."
 *   GET  /:id/evidence/events   — SSE progress ("with progress shown to
 *                                  the user"), one event per status-map
 *                                  change, closed when every source is
 *                                  terminal.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND_MESSAGE = 'Resume not found';
const REFRESH_FAILED_MESSAGE =
  'The evidence check could not be started — the background worker is offline. Please try again later.';
const REFRESH_UNCONFIGURED_MESSAGE =
  'Evidence refresh is not available in this build.';

/** How often the SSE handler re-reads the status map. */
const SSE_POLL_MS = 1000;
/** Heartbeat cadence, in polls — keeps proxies from closing an idle stream. */
const SSE_HEARTBEAT_POLLS = 15;

const TERMINAL_STATES = new Set(['done', 'failed', 'skipped']);

export interface EvidenceMount {
  store: EvidenceStore;
  /** Every evidence route is owner-checked (the auth convention). */
  authStore: AuthStore;
  /** The status map lives on the resumes row. */
  resumes: ResumesStore;
  /**
   * Re-detect + re-enqueue, wired to the evidence system. Its failure
   * is reported (503), never fatal to anything else.
   */
  onRefresh?: (resumeId: string) => Promise<void>;
}

function allSourcesTerminal(status: EvidenceStatus | null): boolean {
  if (!status) {
    // A resume from before the pipeline: nothing will ever stream.
    return true;
  }
  return (Object.keys(status) as EvidenceSource[]).every((source) =>
    TERMINAL_STATES.has(status[source].state),
  );
}

export function createEvidenceRouter({
  store,
  authStore,
  resumes,
  onRefresh,
}: EvidenceMount): Router {
  const router = Router();

  const fail = (res: Response, status: number, body: unknown): void => {
    if (res.writableEnded) {
      return;
    }
    res.status(status).json(body);
  };

  /** Auth + uuid + ownership; returns the owned row or fails the response. */
  const ownedResume = async (
    req: Request,
    res: Response,
  ): Promise<{ id: string } | null> => {
    const user = await sessionUser(authStore, req);
    if (!user) {
      fail(res, 401, { message: 'Not signed in' });
      return null;
    }
    const idParam = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;
    if (!idParam || !UUID_RE.test(idParam)) {
      fail(res, 404, { message: NOT_FOUND_MESSAGE });
      return null;
    }
    const resume = await resumes.getOwnedResume(idParam, user.id);
    if (!resume) {
      fail(res, 404, { message: NOT_FOUND_MESSAGE });
      return null;
    }
    return resume;
  };

  router.get('/:id/evidence', (req: Request, res: Response) => {
    void (async () => {
      const resume = await ownedResume(req, res);
      if (!resume) {
        return;
      }
      const [evidenceStatus, items] = await Promise.all([
        resumes.getEvidenceStatus(resume.id),
        store.listForResume(resume.id),
      ]);
      res.status(200).json(
        EvidenceResponseSchema.parse({
          resume: { id: resume.id },
          evidenceStatus,
          items,
        }),
      );
    })().catch((err: unknown) => {
      console.error(
        `evidence read: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      fail(res, 500, { message: 'Evidence could not be read.' });
    });
  });

  router.post('/:id/evidence/refresh', (req: Request, res: Response) => {
    void (async () => {
      const resume = await ownedResume(req, res);
      if (!resume) {
        return;
      }
      if (!onRefresh) {
        fail(res, 503, { message: REFRESH_UNCONFIGURED_MESSAGE });
        return;
      }
      try {
        await onRefresh(resume.id);
      } catch (err) {
        console.error(
          `evidence refresh: could not enqueue for resume=${resume.id.slice(0, 8)}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        fail(res, 503, { message: REFRESH_FAILED_MESSAGE });
        return;
      }
      const evidenceStatus = await resumes.getEvidenceStatus(resume.id);
      res.status(200).json(
        EvidenceStatusResponseSchema.parse({
          resume: { id: resume.id },
          evidenceStatus,
        }),
      );
    })().catch((err: unknown) => {
      console.error(
        `evidence refresh: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      fail(res, 500, { message: REFRESH_FAILED_MESSAGE });
    });
  });

  /**
   * SSE progress: an event the moment the stream opens, then one event
   * per status change; the stream closes once every source is terminal
   * (done / failed / skipped) or when the client disconnects.
   */
  router.get('/:id/evidence/events', (req: Request, res: Response) => {
    void (async () => {
      const resume = await ownedResume(req, res);
      if (!resume) {
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();

      let timer: ReturnType<typeof setInterval> | undefined;
      let closed = false;
      let polls = 0;
      let lastPayload = '';

      const send = (status: EvidenceStatus | null): void => {
        // Same rule as the JSON routes above: our own output is validated
        // too — the SSE stream is not the one path that skips it.
        const json = JSON.stringify(
          EvidenceStatusResponseSchema.parse({
            resume: { id: resume.id },
            evidenceStatus: status,
          }),
        );
        if (json === lastPayload) {
          return;
        }
        lastPayload = json;
        res.write(`event: status\ndata: ${json}\n\n`);
      };

      const stop = (end: boolean): void => {
        if (closed) {
          return;
        }
        closed = true;
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
        if (end) {
          res.end();
        }
      };

      const tick = async (): Promise<void> => {
        if (closed) {
          return;
        }
        try {
          const status = await resumes.getEvidenceStatus(resume.id);
          send(status);
          if (allSourcesTerminal(status)) {
            stop(true);
            return;
          }
          polls += 1;
          if (polls % SSE_HEARTBEAT_POLLS === 0) {
            res.write(': keep-alive\n\n');
          }
        } catch (err) {
          console.error(
            `evidence events: status read failed for resume=${resume.id.slice(0, 8)}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          // The stream cannot report a status it can no longer read —
          // end it honestly rather than hang the client.
          stop(true);
        }
      };

      // The immediate first tick gives the client its opening event.
      await tick();
      if (!closed) {
        timer = setInterval(() => {
          void tick();
        }, SSE_POLL_MS);
        req.on('close', () => stop(false));
      }
    })().catch((err: unknown) => {
      console.error(
        `evidence events: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      if (!res.headersSent) {
        fail(res, 500, { message: 'Evidence progress could not be read.' });
        return;
      }
      res.end();
    });
  });

  return router;
}
