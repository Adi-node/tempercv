import type { EvidenceSource, EvidenceStatus } from '@tempercv/shared';
import { type Job, PgBoss } from 'pg-boss';
import type { ResumesStore } from '../resumes/store';
import { fetchCodeforcesEvidence } from './codeforces';
import { detectEvidenceTargets } from './detect';
import { fetchGithubEvidence } from './github';
import {
  createEvidenceDeadHandler,
  createEvidenceWorkHandler,
  type EvidenceFetchers,
  EvidenceJobDataSchema,
} from './handler';
import { fetchLeetcodeEvidence } from './leetcode';
import { EVIDENCE_QUEUEING_FAILED_MESSAGE } from './messages';
import type { EvidenceStore } from './store';

/**
 * P1.6 — pg-boss as the evidence fetch carrier (the plan: "Fetches run
 * through pg-boss"). A SEPARATE queue from 'llm': that one is the global
 * Google throttle; these jobs hit GitHub / Codeforces / LeetCode with
 * their own budgets, so they never queue behind an LLM call.
 *
 * Job policy: one job per (resume, source) so a dead link on one
 * platform can never block another (blueprint rule). retryLimit 1 —
 * platform errors are already fetch_error rows (the fetchers never
 * throw for them), so a retry only covers our own infrastructure;
 * replaceSourceItems keeps a retry idempotent. 300 s expiry: the GitHub
 * fetcher makes up to ~32 requests, Codeforces paginates submissions —
 * a hung call must not wedge the worker, but honest work must not be
 * killed mid-run either.
 */

export const EVIDENCE_QUEUE = 'evidence';
export const EVIDENCE_DEAD_QUEUE = 'evidence-dead';

/** The fetchers a production system runs with (tests inject stubs). */
export const realEvidenceFetchers: EvidenceFetchers = {
  github: fetchGithubEvidence,
  codeforces: fetchCodeforcesEvidence,
  leetcode: fetchLeetcodeEvidence,
};

export interface EvidenceSystemOptions {
  connectionString: string;
  resumes: ResumesStore;
  evidence: EvidenceStore;
  fetchers?: EvidenceFetchers;
  fetch?: typeof fetch;
  /** pg-boss connection pool size (it owns its connections). */
  maxConnections?: number;
  log?: (line: string) => void;
}

export interface EvidenceSystem {
  /**
   * Detect links in the stored parse result, write the initial status
   * map, and queue one job per source that has targets. Used at upload
   * AND by the Refresh click (the blueprint: fetched once at upload,
   * then only on the user's click, never on a schedule).
   */
  enqueueEvidenceFetch(resumeId: string): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

function initialStatusFor(targets: {
  github: string[];
  leetcode: string[];
  codeforces: string[];
}): EvidenceStatus {
  const stateFor = (list: string[]) =>
    list.length > 0
      ? { state: 'pending' as const, message: null }
      : { state: 'skipped' as const, message: null };
  return {
    github: stateFor(targets.github),
    leetcode: stateFor(targets.leetcode),
    codeforces: stateFor(targets.codeforces),
  };
}

export function createEvidenceSystem(
  opts: EvidenceSystemOptions,
): EvidenceSystem {
  const log = opts.log ?? ((line: string) => console.log(line));

  const boss = new PgBoss({
    connectionString: opts.connectionString,
    max: opts.maxConnections ?? 5,
    application_name: 'tempercv-pgboss-evidence',
  });
  boss.on('error', (err) => {
    log(`pgboss: error: ${err.message}`);
  });
  boss.on('warning', (w) => {
    log(`pgboss: warning: ${w.message}`);
  });

  const workHandler = createEvidenceWorkHandler({
    resumes: opts.resumes,
    evidence: opts.evidence,
    fetchers: opts.fetchers ?? realEvidenceFetchers,
    fetch: opts.fetch ?? globalThis.fetch,
    log,
  });
  const deadHandler = createEvidenceDeadHandler({
    resumes: opts.resumes,
    evidence: opts.evidence,
    log,
  });

  const sendJob = async (
    resumeId: string,
    source: EvidenceSource,
  ): Promise<void> => {
    try {
      await boss.send(
        EVIDENCE_QUEUE,
        { kind: 'evidence', resumeId, source },
        {
          retryLimit: 1,
          retryBackoff: true,
          retryDelay: 10,
          expireInSeconds: 300,
          deadLetter: EVIDENCE_DEAD_QUEUE,
        },
      );
      log(
        `evidence: queued ${source} fetch for resume=${resumeId.slice(0, 8)}`,
      );
    } catch (err) {
      // One source's queueing failure never blocks the others — the
      // blueprint's rule applied to our own infrastructure.
      await opts.resumes.setEvidenceSource(resumeId, source, {
        state: 'failed',
        message: EVIDENCE_QUEUEING_FAILED_MESSAGE,
      });
      log(
        `evidence: could not queue ${source} fetch for resume=${resumeId.slice(0, 8)}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  };

  return {
    async enqueueEvidenceFetch(resumeId: string): Promise<void> {
      const parse = await opts.resumes.getParseResult(resumeId);
      if (!parse) {
        log(
          `evidence: no parse result for resume=${resumeId.slice(0, 8)} — nothing to fetch`,
        );
        return;
      }
      const targets = detectEvidenceTargets(parse);
      await opts.resumes.setEvidenceStatus(resumeId, initialStatusFor(targets));
      for (const source of ['github', 'leetcode', 'codeforces'] as const) {
        if (targets[source].length > 0) {
          await sendJob(resumeId, source);
        }
      }
    },

    async start(): Promise<void> {
      await boss.start();
      // pg-boss v12 wants queues created before workers attach (the P1.5
      // lesson); createQueue is idempotent, dead-letter queue first.
      await boss.createQueue(EVIDENCE_DEAD_QUEUE);
      await boss.createQueue(EVIDENCE_QUEUE, {
        retryLimit: 1,
        retryBackoff: true,
        retryDelay: 10,
        expireInSeconds: 300,
        deadLetter: EVIDENCE_DEAD_QUEUE,
      });
      // Three sources = three independent APIs: let their jobs run in
      // parallel. The external platforms rate-limit us, not our own
      // worker — batch 1 keeps the ordering story simple.
      await boss.work(
        EVIDENCE_QUEUE,
        { batchSize: 1, localConcurrency: 3, pollingIntervalSeconds: 1 },
        async (jobs: Job<object>[]) => {
          for (const job of jobs) {
            // Dispatch is Zod-validated per kind, same as the llm queue.
            if (!EvidenceJobDataSchema.safeParse(job.data).success) {
              throw new Error(
                `evidence: unknown or malformed job data (id=${job.id})`,
              );
            }
            await workHandler(job.data, job.signal);
          }
        },
      );
      await boss.work(
        EVIDENCE_DEAD_QUEUE,
        { batchSize: 1, pollingIntervalSeconds: 5 },
        async (jobs: Job<object>[]) => {
          for (const job of jobs) {
            await deadHandler(job.data, job.signal);
          }
        },
      );
      log(
        'evidence: queue system started (queue=evidence, deadLetter=evidence-dead)',
      );
    },

    async stop(): Promise<void> {
      await boss.stop();
    },
  };
}
