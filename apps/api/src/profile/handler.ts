import { z } from 'zod';
import {
  LlmCapacityError,
  LlmInvalidOutputError,
  LlmNotConfiguredError,
} from '../llm/errors';
import { extractProfile, type ProfileExtractionDeps } from './extract';

/**
 * P1.5 — the pg-boss job boundary. A handler that THROWS means "transient"
 * to pg-boss: the job is retried with backoff (retryLimit 2) and lands in
 * the dead-letter queue when retries are exhausted. The permanent failures
 * (capacity, invalid output, missing keys) instead mark the resume failed
 * with a human message and complete the job — no retry can fix today's
 * exhausted quota.
 */

/** The 'llm' queue job data — one discriminated union for all call kinds. */
export const ProfileJobDataSchema = z.object({
  kind: z.literal('profile'),
  resumeId: z.uuid(),
});
export type ProfileJobData = z.infer<typeof ProfileJobDataSchema>;

export const PROFILE_RETRY_EXHAUSTED_MESSAGE =
  'The profile could not be extracted after several attempts. Please upload the resume again.';

export type ProfileWorkHandler = (
  data: unknown,
  signal: AbortSignal,
) => Promise<void>;

/** The main-queue handler: Zod-parse the job data, run, classify failures. */
export function createProfileWorkHandler(
  deps: ProfileExtractionDeps,
): ProfileWorkHandler {
  return async (data: unknown, signal: AbortSignal) => {
    const job = ProfileJobDataSchema.parse(data);
    try {
      await extractProfile(deps, job.resumeId, signal);
    } catch (err) {
      if (
        err instanceof LlmCapacityError ||
        err instanceof LlmInvalidOutputError ||
        err instanceof LlmNotConfiguredError
      ) {
        // Permanent for today: record the honest state, complete the job.
        await deps.resumes.setProfileStatus(
          job.resumeId,
          'failed',
          err.message,
        );
        return;
      }
      throw err; // transient: pg-boss retries, dead-letters when out
    }
  };
}

/** The dead-letter handler: retries exhausted, the honest final state. */
export function createProfileDeadHandler(
  deps: Pick<ProfileExtractionDeps, 'resumes' | 'log'>,
): ProfileWorkHandler {
  return async (data: unknown) => {
    const job = ProfileJobDataSchema.parse(data);
    await deps.resumes.setProfileStatus(
      job.resumeId,
      'failed',
      PROFILE_RETRY_EXHAUSTED_MESSAGE,
    );
  };
}
