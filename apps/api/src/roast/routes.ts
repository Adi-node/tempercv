import {
  RoastProgressEventSchema,
  RoastStartRequestSchema,
  type Tone,
  ToneSchema,
} from '@tempercv/shared';
import express, { type Request, type Response, Router } from 'express';
import { sessionUser } from '../auth/current-user';
import type { AuthStore } from '../auth/store';
import type { ResumesStore } from '../resumes/store';
import type { VersionsStore } from '../versions/store';
import type { RoastProgressTracker } from './progress';
import type { StartRoastRequest, StartRoastResult } from './run';
import type { RoastRunsStore } from './runs-store';
import {
  ROAST_DONE_MESSAGE,
  ROAST_EMPTY_MESSAGE,
  ROAST_FAILED_MESSAGE,
  ROAST_INTERRUPTED_MESSAGE,
  ROAST_NOT_READY_MESSAGE,
  roastLimitMessage,
  toRoastRunResponse,
} from './view';

/**
 * P2.8 — the Roast HTTP + SSE layer, mounted under /api/resumes
 * (app.ts), wired to the P2.7 service (`startRoast` / `ensureTone`):
 *
 *   POST /:id/roast                — start (or join/cache) a roast;
 *                                     body: { tone?, jdText? }.
 *   GET  /:id/roast/:runId          — one run: progress or report.
 *   GET  /:id/roast/:runId/events   — SSE progress ("formatting,
 *                                     GitHub, then each section"),
 *                                     closing on the run's terminal
 *                                     state.
 *   POST /:id/roast/:runId/tone     — add a tone's stored rewrites;
 *                                     wording only, never a re-run.
 *
 * House conventions, unchanged from the P1.6 evidence routes:
 * owner-checked (auth + uuid + ownership), our own output validated
 * (the SSE stream included — RoastProgressEventSchema), failures as
 * one human sentence, counts never resume content in logs.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND_MESSAGE = 'Resume not found';
const RUN_NOT_FOUND_MESSAGE = 'Roast run not found';
const INVALID_BODY_MESSAGE =
  'The roast request could not be read — pick a tone (gentle, honest, savage) and keep the job description under 20,000 characters.';
const INVALID_TONE_MESSAGE = 'Pick a tone: gentle, honest or savage.';
const TONE_NOT_READY_MESSAGE =
  'The tone can be changed once the roast is complete.';
const TONE_FAILED_MESSAGE =
  'The tone rewrite could not run right now — the honest wording stands. Try again in a moment.';

/** How often the SSE handler re-reads the run + live stage. */
const SSE_POLL_MS = 1000;
/** Heartbeat cadence, in polls — keeps proxies from closing an idle stream. */
const SSE_HEARTBEAT_POLLS = 15;

export interface RoastMount {
  /** Every roast route is owner-checked (the auth convention). */
  authStore: AuthStore;
  resumes: ResumesStore;
  versions: VersionsStore;
  runs: RoastRunsStore;
  usage: UsageStoreLike;
  /**
   * This process's live-run registry: a run present here has an
   * engine attached; a 'running' row absent here died with the
   * process (single-process deployment, progress.ts).
   */
  tracker: RoastProgressTracker;
  /** startRoast over the wired engine deps (index.ts owns the LlmClient). */
  start: (req: StartRoastRequest) => Promise<StartRoastResult>;
  /** ensureTone over the same deps — wording only, never a re-run. */
  applyTone: (runId: string, tone: Tone) => Promise<void>;
  log?: (line: string) => void;
}

/** The one piece of the P2.7 usage store the stale-run recovery needs. */
interface UsageStoreLike {
  refundRoast(userId: string, day: string): Promise<void>;
}

export function createRoastRouter(mount: RoastMount): Router {
  const router = Router();
  // Parsed per route: router-wide, this would also cap (at 128kb) the
  // editor's saves, which pass through this router under the same prefix.
  const json = express.json({ limit: '128kb' });

  const log = mount.log ?? (() => {});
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
  ): Promise<{ id: string; userId: string } | null> => {
    const user = await sessionUser(mount.authStore, req);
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
    const resume = await mount.resumes.getOwnedResume(idParam, user.id);
    if (!resume) {
      fail(res, 404, { message: NOT_FOUND_MESSAGE });
      return null;
    }
    return { id: resume.id, userId: user.id };
  };

  /**
   * The run for this resume's base version, owner-guarded first:
   * a run id from another resume/version answers 404, never a leak.
   */
  const ownedRun = async (
    req: Request,
    res: Response,
  ): Promise<{ resumeId: string; runId: string } | null> => {
    const resume = await ownedResume(req, res);
    if (!resume) {
      return null;
    }
    const runParam = Array.isArray(req.params.runId)
      ? req.params.runId[0]
      : req.params.runId;
    if (!runParam || !UUID_RE.test(runParam)) {
      fail(res, 404, { message: RUN_NOT_FOUND_MESSAGE });
      return null;
    }
    const [run, version] = await Promise.all([
      mount.runs.getRun(runParam),
      mount.versions.getBaseVersion(resume.id),
    ]);
    if (!run || !version || run.versionId !== version.id) {
      fail(res, 404, { message: RUN_NOT_FOUND_MESSAGE });
      return null;
    }
    return { resumeId: resume.id, runId: run.id };
  };

  /**
   * A 'running' row with no live engine died with its process (a dev
   * restart, a crash). Mark it failed, give its slot back (P2.7:
   * "a failed run refunds its slot" — the refund lands on today's
   * counter, which is exact for same-day crashes and one slot of
   * grace otherwise), and let the caller start fresh: failed runs
   * fall out of the unique cache index, so the retry works.
   */
  const recoverStaleRun = async (
    userId: string,
    runId: string,
  ): Promise<void> => {
    await mount.runs.failRun(runId).catch(() => {});
    await mount.usage
      .refundRoast(userId, new Date().toISOString().slice(0, 10))
      .catch(() => {});
    log(
      `roast: run=${runId.slice(0, 8)} stale (engine gone) — failed, slot refunded`,
    );
  };

  router.post('/:id/roast', json, (req: Request, res: Response) => {
    void (async () => {
      const resume = await ownedResume(req, res);
      if (!resume) {
        return;
      }
      const parsed = RoastStartRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        fail(res, 400, { message: INVALID_BODY_MESSAGE });
        return;
      }
      const request: StartRoastRequest = {
        userId: resume.userId,
        resumeId: resume.id,
        ...(parsed.data.tone !== undefined ? { tone: parsed.data.tone } : {}),
        ...(parsed.data.jdText !== undefined
          ? { jdText: parsed.data.jdText }
          : {}),
      };
      let result = await mount.start(request);
      if (result.kind === 'running' && !mount.tracker.has(result.run.id)) {
        await recoverStaleRun(resume.userId, result.run.id);
        result = await mount.start(request);
      }
      switch (result.kind) {
        case 'not_found':
          fail(res, 404, { message: NOT_FOUND_MESSAGE });
          return;
        case 'not_ready':
          fail(res, 409, { message: ROAST_NOT_READY_MESSAGE });
          return;
        case 'empty':
          fail(res, 409, { message: ROAST_EMPTY_MESSAGE });
          return;
        case 'limit':
          fail(res, 429, {
            message: roastLimitMessage(result.used, result.limit),
          });
          return;
        case 'cached': {
          res.status(200).json(
            toRoastRunResponse({
              resumeId: resume.id,
              run: result.run,
              cached: true,
            }),
          );
          return;
        }
        case 'running': {
          res.status(200).json(
            toRoastRunResponse({
              resumeId: resume.id,
              run: result.run,
              progress: mount.tracker.get(result.run.id),
            }),
          );
          return;
        }
        case 'started': {
          res.status(201).json(
            toRoastRunResponse({
              resumeId: resume.id,
              run: result.run,
              progress: mount.tracker.get(result.run.id),
            }),
          );
          return;
        }
      }
    })().catch((err: unknown) => {
      console.error(
        `roast start: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      fail(res, 500, {
        message: 'The roast could not be started. Please try again.',
      });
    });
  });

  router.get('/:id/roast/:runId', (req: Request, res: Response) => {
    void (async () => {
      const owned = await ownedRun(req, res);
      if (!owned) {
        return;
      }
      const run = await mount.runs.getRun(owned.runId);
      if (!run) {
        fail(res, 404, { message: RUN_NOT_FOUND_MESSAGE });
        return;
      }
      res.status(200).json(
        toRoastRunResponse({
          resumeId: owned.resumeId,
          run,
          progress: mount.tracker.get(owned.runId),
        }),
      );
    })().catch((err: unknown) => {
      console.error(
        `roast read: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      fail(res, 500, { message: 'The roast report could not be read.' });
    });
  });

  /**
   * SSE progress: one event per stage change while the engine runs,
   * closing when the run reaches its terminal state — 'complete'
   * waits for the engine to settle so a still-rewriting tone finishes
   * on screen; a 'running' row with no live engine is the honest
   * interrupted line.
   */
  router.get('/:id/roast/:runId/events', (req: Request, res: Response) => {
    void (async () => {
      const owned = await ownedRun(req, res);
      if (!owned) {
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

      const send = (payload: unknown): void => {
        // The house rule holds on the stream too: our own output is
        // validated, same as the JSON routes above.
        const json = JSON.stringify(RoastProgressEventSchema.parse(payload));
        if (json === lastPayload) {
          return;
        }
        lastPayload = json;
        res.write(`event: progress\ndata: ${json}\n\n`);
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
          const run = await mount.runs.getRun(owned.runId);
          if (!run) {
            // The row vanished mid-stream (a delete flow) — end honestly.
            stop(true);
            return;
          }
          const progress = mount.tracker.get(owned.runId);
          if (run.status === 'running') {
            if (progress === null) {
              send({
                run: { id: run.id, status: 'failed' },
                progress: {
                  stage: 'interrupted',
                  message: ROAST_INTERRUPTED_MESSAGE,
                },
                message: ROAST_INTERRUPTED_MESSAGE,
              });
              stop(true);
              return;
            }
            send({
              run: { id: run.id, status: 'running' },
              progress,
              message: progress.message,
            });
          } else if (run.status === 'failed') {
            send({
              run: { id: run.id, status: 'failed' },
              message: ROAST_FAILED_MESSAGE,
            });
            stop(true);
            return;
          } else if (progress === null) {
            // Complete AND settled: the tone has landed too.
            send({
              run: { id: run.id, status: 'complete' },
              message: ROAST_DONE_MESSAGE,
            });
            stop(true);
            return;
          } else {
            // Complete but the engine still holds the run — the
            // requested tone's rewrite is finishing. Stream it.
            send({
              run: { id: run.id, status: 'complete' },
              progress,
              message: progress.message,
            });
          }
          polls += 1;
          if (polls % SSE_HEARTBEAT_POLLS === 0) {
            res.write(': keep-alive\n\n');
          }
        } catch (err) {
          console.error(
            `roast events: run read failed for run=${owned.runId.slice(0, 8)}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          // The stream cannot report a state it can no longer read —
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
        `roast events: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      if (!res.headersSent) {
        fail(res, 500, { message: 'Roast progress could not be read.' });
        return;
      }
      res.end();
    });
  });

  router.post('/:id/roast/:runId/tone', json, (req: Request, res: Response) => {
    void (async () => {
      const owned = await ownedRun(req, res);
      if (!owned) {
        return;
      }
      const toneParsed = ToneSchema.safeParse(
        typeof req.body === 'object' && req.body !== null && 'tone' in req.body
          ? (req.body as { tone: unknown }).tone
          : undefined,
      );
      if (!toneParsed.success) {
        fail(res, 400, { message: INVALID_TONE_MESSAGE });
        return;
      }
      const run = await mount.runs.getRun(owned.runId);
      if (!run) {
        fail(res, 404, { message: RUN_NOT_FOUND_MESSAGE });
        return;
      }
      if (run.status !== 'complete') {
        fail(res, 409, { message: TONE_NOT_READY_MESSAGE });
        return;
      }
      try {
        await mount.applyTone(owned.runId, toneParsed.data);
      } catch (err) {
        console.error(
          `roast tone: rewrite failed for run=${owned.runId.slice(0, 8)}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        fail(res, 503, { message: TONE_FAILED_MESSAGE });
        return;
      }
      const fresh = await mount.runs.getRun(owned.runId);
      if (!fresh) {
        fail(res, 404, { message: RUN_NOT_FOUND_MESSAGE });
        return;
      }
      res
        .status(200)
        .json(toRoastRunResponse({ resumeId: owned.resumeId, run: fresh }));
    })().catch((err: unknown) => {
      console.error(
        `roast tone: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      fail(res, 500, {
        message: 'The tone could not be changed. Please try again.',
      });
    });
  });

  return router;
}
