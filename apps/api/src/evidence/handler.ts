import type { EvidenceSource } from '@tempercv/shared';
import { z } from 'zod';
import type { ResumesStore } from '../resumes/store';
import { detectEvidenceTargets } from './detect';
import { EVIDENCE_RETRY_EXHAUSTED_MESSAGE } from './messages';
import type { EvidenceStore } from './store';
import type { FetchEvidence } from './types';

/**
 * P1.6 — the pg-boss job boundary for evidence fetches, mirroring the
 * P1.5 profile handler. The plan: "Fetches run through pg-boss … every
 * item is tagged with its source; failures become 'could not be checked'
 * and never block."
 *
 * Policy split (same convention as profile/handler.ts):
 *   - Platform failures never reach this handler as throws — the fetchers
 *     turn them into fetch_error items. A THROW here means our own
 *     infrastructure (the stores): transient by definition, pg-boss
 *     retries once, then the dead-letter handler records the honest
 *     failed state. replaceSourceItems deletes-before-insert, so a retry
 *     can never duplicate rows.
 *   - A deleted resume no-ops its jobs (getParseResult null / status
 *     writes returning false), exactly like the profile handler.
 */

/** The 'evidence' queue job data — one job per source per resume. */
export const EvidenceJobDataSchema = z.object({
  kind: z.literal('evidence'),
  resumeId: z.uuid(),
  source: z.enum(['github', 'leetcode', 'codeforces']),
});
export type EvidenceJobData = z.infer<typeof EvidenceJobDataSchema>;

/**
 * P1.8 review: a dead-letter whose strict schema fails must not throw
 * again inside the dead queue (the resume would sit pending forever).
 * The dead state needs only resumeId + source; anything less is logged,
 * never thrown.
 */
const DeadEvidenceRefSchema = z
  .object({
    resumeId: z.uuid(),
    source: z.enum(['github', 'leetcode', 'codeforces']),
  })
  .passthrough();

export type EvidenceWorkHandler = (
  data: unknown,
  signal: AbortSignal,
) => Promise<void>;

/** The three fetchers, injectable so tests stub them. */
export interface EvidenceFetchers {
  github: FetchEvidence;
  codeforces: FetchEvidence;
  leetcode: FetchEvidence;
}

export interface EvidenceWorkDeps {
  resumes: ResumesStore;
  evidence: EvidenceStore;
  fetchers: EvidenceFetchers;
  /** The HTTP client the fetchers get (tests inject a stub). */
  fetch: typeof fetch;
  /**
   * Pacing for platforms that document a request-rate limit. Tests omit
   * it (fetcher stubs never call it); production passes a real sleep.
   */
  wait?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export function createEvidenceWorkHandler(
  deps: EvidenceWorkDeps,
): EvidenceWorkHandler {
  const wait: (ms: number) => Promise<void> =
    deps.wait ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return async (data: unknown, signal: AbortSignal) => {
    const job = EvidenceJobDataSchema.parse(data);
    const log = deps.log ?? (() => {});
    const source: EvidenceSource = job.source;

    const parse = await deps.resumes.getParseResult(job.resumeId);
    if (!parse) {
      // The resume is gone — a deleted resume's jobs no-op.
      return;
    }

    const exists = await deps.resumes.setEvidenceSource(job.resumeId, source, {
      state: 'fetching',
      message: null,
    });
    if (!exists) {
      return;
    }

    // Detection is pure and cheap; re-running it here (instead of
    // trusting the enqueue-time map) keeps a retried job consistent with
    // what is actually in the stored parse result.
    const targets = detectEvidenceTargets(parse)[source];
    if (targets.length === 0) {
      await deps.resumes.setEvidenceSource(job.resumeId, source, {
        state: 'skipped',
        message: null,
      });
      log(`evidence: ${source} skipped (no links found)`);
      return;
    }

    const items = await deps.fetchers[source](targets, {
      fetch: deps.fetch,
      wait,
      log,
      signal,
    });

    // The store re-validates every item against its shared schema and
    // replaces this source's rows (idempotent under pg-boss retry).
    await deps.evidence.replaceSourceItems(job.resumeId, source, items);
    await deps.resumes.setEvidenceSource(job.resumeId, source, {
      state: 'done',
      message: null,
    });
    log(
      `evidence: ${source} done — targets ${targets.length}, items ${items.length}`,
    );
  };
}

export interface EvidenceDeadDeps {
  resumes: ResumesStore;
  evidence: EvidenceStore;
  log?: (line: string) => void;
}

/**
 * The dead-letter handler: retries exhausted, the honest final state —
 * the source is marked failed and ONE "could not be checked" row lands,
 * so the evidence view reports it (blueprint rule: report what could not
 * be checked; never block).
 */
export function createEvidenceDeadHandler(
  deps: EvidenceDeadDeps,
): EvidenceWorkHandler {
  return async (data: unknown) => {
    const log = deps.log ?? (() => {});
    const strict = EvidenceJobDataSchema.safeParse(data);
    let job: { resumeId: string; source: EvidenceJobData['source'] };
    if (strict.success) {
      job = strict.data;
    } else {
      const loose = DeadEvidenceRefSchema.safeParse(data);
      if (!loose.success) {
        log(
          'evidence: dead-letter job data unrecognizable — no source to mark',
        );
        return;
      }
      job = loose.data;
      log(
        `evidence: dead-letter job data invalid — ${job.source} marked failed honestly`,
      );
    }
    const status = {
      state: 'failed' as const,
      message: EVIDENCE_RETRY_EXHAUSTED_MESSAGE,
    };
    const exists = await deps.resumes.setEvidenceSource(
      job.resumeId,
      job.source,
      status,
    );
    if (!exists) {
      return;
    }
    await deps.evidence.insertFetchError(job.resumeId, job.source, status);
    log(`evidence: ${job.source} failed after retries — reported`);
  };
}
