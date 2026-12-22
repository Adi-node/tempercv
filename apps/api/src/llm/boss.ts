import { type Job, PgBoss } from 'pg-boss';
import { z } from 'zod';
import {
  createProfileDeadHandler,
  createProfileWorkHandler,
  ProfileJobDataSchema,
} from '../profile/handler';
import type { ResumesStore } from '../resumes/store';
import {
  createRoastSectionDeadHandler,
  createRoastSectionWorkHandler,
  RoastSectionJobDataSchema,
} from '../roast/handler';
import type { VersionsStore } from '../versions/store';
import type { LlmClient } from './client';

/**
 * P1.5 — pg-boss as the job queue AND the global LLM throttle (blueprint:
 * "pg-boss, a queue stored in Postgres, doubled as the global LLM
 * throttle"). One queue ('llm') carries every LLM call; the per-provider
 * pacing, shared daily counter and 429 handling live in the LLM client
 * this system hands to handlers.
 *
 * P2.3 adds the section-analysis kind: one job per section (one LLM call
 * each), so sections run in parallel and a failed section retries alone.
 * The worker count rose with it — the pacer is the real guard.
 *
 * Job policy (retryLimit 2, exponential backoff from 5 s, 120 s expiry so
 * a hung call cannot wedge a worker, dead-letter queue): a thrown error
 * is transient by definition; permanent failures are classified inside the
 * handler instead.
 */

export const LLM_QUEUE = 'llm';
export const LLM_DEAD_QUEUE = 'llm-dead';

/** Every job kind the 'llm' queue carries — dispatch is Zod-validated. */
export const LlmJobDataSchema = z.discriminatedUnion('kind', [
  ProfileJobDataSchema,
  RoastSectionJobDataSchema,
]);
export type LlmJobData = z.infer<typeof LlmJobDataSchema>;

/**
 * How many workers process the queue. Profile extraction proved the
 * sequential flow; P2.3's per-section jobs are one small call each, so
 * four workers run them side by side. The pacer (8 requests/minute to
 * Google) is the real throttle — extra workers just wait for slots.
 */
export const LLM_WORKER_CONCURRENCY = 4;

export interface LlmSystemOptions {
  connectionString: string;
  resumes: ResumesStore;
  versions: VersionsStore;
  llm: LlmClient;
  /** pg-boss connection pool size (it owns its connections). */
  maxConnections?: number;
  log?: (line: string) => void;
}

export interface LlmSystem {
  /** Queue the profile extraction for a freshly uploaded resume. */
  enqueueProfileExtraction(resumeId: string): Promise<void>;

  /**
   * P2.3 — queue one section-analysis job per section of the resume's
   * base version. Returns the number of jobs queued (0 when there is no
   * base version yet — the caller is expected to have profile_status
   * ready). The roast run flow (P2.7+) calls this when a roast starts.
   */
  enqueueRoastSectionAnalysis(resumeId: string): Promise<number>;

  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createLlmSystem(opts: LlmSystemOptions): LlmSystem {
  const log = opts.log ?? ((line: string) => console.log(line));

  const boss = new PgBoss({
    connectionString: opts.connectionString,
    max: opts.maxConnections ?? 5,
    application_name: 'tempercv-pgboss',
  });
  boss.on('error', (err) => {
    log(`pgboss: error: ${err.message}`);
  });
  boss.on('warning', (w) => {
    log(`pgboss: warning: ${w.message}`);
  });

  const profileWorkHandler = createProfileWorkHandler({
    resumes: opts.resumes,
    versions: opts.versions,
    llm: opts.llm,
    log,
  });
  const profileDeadHandler = createProfileDeadHandler({
    resumes: opts.resumes,
    log,
  });
  const roastWorkHandler = createRoastSectionWorkHandler({
    versions: opts.versions,
    llm: opts.llm,
    log,
  });
  const roastDeadHandler = createRoastSectionDeadHandler({ log });

  const sendJob = async (data: LlmJobData): Promise<void> => {
    await boss.send(LLM_QUEUE, data, {
      retryLimit: 2,
      retryBackoff: true,
      retryDelay: 5,
      expireInSeconds: 120,
      deadLetter: LLM_DEAD_QUEUE,
    });
  };

  return {
    async enqueueProfileExtraction(resumeId: string): Promise<void> {
      await sendJob({ kind: 'profile', resumeId });
      log(`llm: queued profile extraction for resume=${resumeId.slice(0, 8)}`);
    },

    async enqueueRoastSectionAnalysis(resumeId: string): Promise<number> {
      const version = await opts.versions.getBaseVersion(resumeId);
      if (!version) {
        log(
          `roast: no base version for resume=${resumeId.slice(0, 8)} — no section analysis queued`,
        );
        return 0;
      }
      for (const [index] of version.sections.entries()) {
        await sendJob({ kind: 'roast-section', resumeId, sectionIndex: index });
      }
      log(
        `roast: queued ${version.sections.length} section analyses for resume=${resumeId.slice(0, 8)}`,
      );
      return version.sections.length;
    },

    async start(): Promise<void> {
      await boss.start();
      // pg-boss v12 wants its queues created before workers attach (and
      // send targets them); createQueue is idempotent, so restarts are
      // fine. The dead-letter queue must exist first — the main queue
      // references it.
      await boss.createQueue(LLM_DEAD_QUEUE);
      await boss.createQueue(LLM_QUEUE, {
        retryLimit: 2,
        retryBackoff: true,
        retryDelay: 5,
        expireInSeconds: 120,
        deadLetter: LLM_DEAD_QUEUE,
      });
      // P2.3 raised concurrency: section jobs are one small LLM call
      // each and run side by side (four workers, batch 1 — the
      // evidence-queue pattern). The pacer stays the real guard: it
      // spaces the actual HTTP calls at 8/minute whatever the worker
      // count.
      await boss.work(
        LLM_QUEUE,
        {
          batchSize: 1,
          localConcurrency: LLM_WORKER_CONCURRENCY,
          pollingIntervalSeconds: 1,
        },
        async (jobs: Job<object>[]) => {
          for (const job of jobs) {
            // Dispatch is Zod-validated per kind — a malformed job goes
            // to the dead-letter path like any other failure, never into
            // a handler unchecked.
            const parsed = LlmJobDataSchema.safeParse(job.data);
            if (!parsed.success) {
              throw new Error(
                `llm: unknown or malformed job data (id=${job.id})`,
              );
            }
            switch (parsed.data.kind) {
              case 'profile':
                await profileWorkHandler(job.data, job.signal);
                break;
              case 'roast-section':
                await roastWorkHandler(job.data, job.signal);
                break;
            }
          }
        },
      );
      await boss.work(
        LLM_DEAD_QUEUE,
        { batchSize: 1, pollingIntervalSeconds: 5 },
        async (jobs: Job<object>[]) => {
          for (const job of jobs) {
            // Route by the kind the data still carries; anything not
            // recognizable as a section job keeps the profile dead
            // handler's P1.8 recovery behavior (unknown kinds enqueued
            // before their handler shipped).
            const kind = (job.data as { kind?: unknown }).kind;
            if (kind === 'roast-section') {
              await roastDeadHandler(job.data, job.signal);
            } else {
              await profileDeadHandler(job.data, job.signal);
            }
          }
        },
      );
      log(
        'llm: queue system started (queue=llm, deadLetter=llm-dead, workers=4)',
      );
    },

    async stop(): Promise<void> {
      await boss.stop();
    },
  };
}
