import type {
  FindingCategory,
  RoastRunResponse,
  RoastStartRequest,
} from '@tempercv/shared';
import { RoastRunResponseSchema } from '@tempercv/shared';
import type { RoastProgressState } from './progress';
import { pickTopFindings } from './report';
import type { StoredRoastRun } from './runs-store';

/**
 * P2.8 — the stored-run → HTTP-response mapping, pure and validated:
 * the route parses the result through RoastRunResponseSchema (the
 * house rule: our own output is validated too), so a hand-edited or
 * future-drifted row fails loudly instead of reaching the UI.
 *
 * Tone stays READ-ONLY here: the response ships the neutral wording
 * plus whatever rewrites are stored beside it — the UI picks, a tone
 * change never re-runs the analysis.
 */

export interface RoastRunViewInput {
  resumeId: string;
  run: StoredRoastRun;
  /** Live stage detail while this process's engine runs the roast. */
  progress?: RoastProgressState | null;
  /** True when the run was served from cache — free (P2.7). */
  cached?: boolean;
}

export function toRoastRunResponse(input: RoastRunViewInput): RoastRunResponse {
  const { run } = input;
  const complete =
    run.status === 'complete' &&
    run.ratings !== null &&
    run.verdict !== null &&
    run.strengths !== null;

  return RoastRunResponseSchema.parse({
    resume: { id: input.resumeId },
    run: {
      id: run.id,
      status: run.status,
      ...(input.cached === true ? { cached: true } : {}),
    },
    ...(input.progress !== null && input.progress !== undefined
      ? { progress: input.progress }
      : {}),
    ...(complete
      ? {
          report: {
            ratings: run.ratings,
            verdict: run.verdict,
            strengths: run.strengths,
            findings: run.findings.map((f) => ({
              id: f.id,
              severity: f.severity,
              category: f.category as FindingCategory,
              quote: f.quote,
              itemRef: f.itemRef,
              reason: f.neutralReason,
              fixDirection: f.fixDirection,
              toneTexts: {
                gentle: f.toneTexts.gentle,
                savage: f.toneTexts.savage,
              },
            })),
            // P2.4's decision, live on the read path: recompute, don't store.
            topFindingIds: pickTopFindings(run.findings).map((f) => f.id),
            toneTexts: {
              gentle: run.toneTexts.gentle,
              savage: run.toneTexts.savage,
            },
          },
        }
      : {}),
  });
}

/** The start request's user-facing copy for the not-ready guard. */
export const ROAST_NOT_READY_MESSAGE =
  'The profile is still being built — the roast starts once it is ready.';

/** P3.1 — nothing left to read. */
export const ROAST_EMPTY_MESSAGE =
  'Every section is hidden or deleted — there is nothing to roast.';

/** Human line for the 3/day limit (blueprint: "Cached results do not use the limit"). */
export function roastLimitMessage(used: number, limit: number): string {
  return `Daily roast limit reached — ${used} of ${limit} used. Cached results stay free, and the limit resets at midnight UTC.`;
}

/** The SSE/run-read line for a run that died with its process. */
export const ROAST_INTERRUPTED_MESSAGE =
  "The roast was interrupted before it finished. Start it again — the interrupted run's slot is refunded first.";

/** The SSE line for a run that failed honestly. */
export const ROAST_FAILED_MESSAGE =
  'The roast could not be completed — nothing was charged. You can try again.';

/** The SSE line for a run that finished. */
export const ROAST_DONE_MESSAGE = 'The roast is ready.';

export type { RoastStartRequest };
