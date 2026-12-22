import { type Job, PgBoss } from 'pg-boss';
import {
  createProfileDeadHandler,
  createProfileWorkHandler,
  ProfileJobDataSchema,
} from '../profile/handler';
import type { ResumesStore } from '../resumes/store';
import type { VersionsStore } from '../versions/store';
import type { LlmClient } from './client';

/**
 * P1.5 — pg-boss as the job queue AND the global LLM throttle (blueprint:
 * "pg-boss, a queue stored in Postgres, doubled as the global LLM
 * throttle"). One queue ('llm') carries every LLM call; the per-provider
 * pacing, shared daily counter and 429 fallback live in the LLM client
 * this system hands to handlers.
 *
 * Job policy (retryLimit 2, exponential backoff from 5 s, 120 s expiry so
 * a hung call cannot wedge a worker, dead-letter queue): a thrown error
 * is transient by definition; permanent failures are classified inside the
 * handler instead.
 */

export const LLM_QUEUE = 'llm';
export const LLM_DEAD_QUEUE = 'llm-dead';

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

  const workHandler = createProfileWorkHandler({
    resumes: opts.resumes,
    versions: opts.versions,
    llm: opts.llm,
    log,
  });
  const deadHandler = createProfileDeadHandler({ resumes: opts.resumes, log });

  return {
    async enqueueProfileExtraction(resumeId: string): Promise<void> {
      await boss.send(
        LLM_QUEUE,
        { kind: 'profile', resumeId },
        {
          retryLimit: 2,
          retryBackoff: true,
          retryDelay: 5,
          expireInSeconds: 120,
          deadLetter: LLM_DEAD_QUEUE,
        },
      );
      log(`llm: queued profile extraction for resume=${resumeId.slice(0, 8)}`);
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
      // Batch size 1 + local concurrency 1: the pacer spaces the actual
      // HTTP calls; one worker keeps P1's sequential flow easy to follow.
      // Future steps raise concurrency — the pacer is the real guard.
      await boss.work(
        LLM_QUEUE,
        { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 1 },
        async (jobs: Job<object>[]) => {
          for (const job of jobs) {
            // Dispatch is Zod-validated per kind — a malformed job goes
            // to the dead-letter path like any other failure, never into
            // a handler unchecked.
            const parsed = ProfileJobDataSchema.safeParse(job.data);
            if (!parsed.success) {
              throw new Error(
                `llm: unknown or malformed job data (id=${job.id})`,
              );
            }
            await workHandler(job.data, job.signal);
          }
        },
      );
      await boss.work(
        LLM_DEAD_QUEUE,
        { batchSize: 1, pollingIntervalSeconds: 5 },
        async (jobs: Job<object>[]) => {
          for (const job of jobs) {
            await deadHandler(job.data, job.signal);
          }
        },
      );
      log('llm: queue system started (queue=llm, deadLetter=llm-dead)');
    },

    async stop(): Promise<void> {
      await boss.stop();
    },
  };
}
