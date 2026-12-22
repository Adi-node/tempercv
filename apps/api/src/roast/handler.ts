import { z } from 'zod';
import {
  LlmCapacityError,
  LlmInvalidOutputError,
  LlmNotConfiguredError,
} from '../llm/errors';
import type { VersionsStore } from '../versions/store';
import { analyzeSection, type SectionAnalysisDeps } from './analyze';

/**
 * P2.3 — the pg-boss job boundary for section analysis. One job = one
 * section = one LLM call, so a failed section retries alone and can
 * never block the others (the evidence-queue lesson).
 *
 * Honest interim state, deliberate and recorded in plan.md: the findings
 * are computed and counted in the log, NOT persisted — a findings row
 * needs its roast_runs row, and the run lifecycle (creation, caching by
 * input hash, limits) is P2.7's step. Until then this handler proves the
 * queue mechanics; P2.7 will attach persistence without changing the
 * job shape.
 *
 * Failure classification mirrors the profile handler (P1.5): the
 * permanent LLM failures complete the job with an honest log; anything
 * else is transient — pg-boss retries it and the dead-letter handler
 * reports.
 */

/** The 'llm' queue job data for the section-analysis kind. */
export const RoastSectionJobDataSchema = z.object({
  kind: z.literal('roast-section'),
  resumeId: z.uuid(),
  /** Index into the base version's stored sections array. */
  sectionIndex: z.number().int().min(0),
});
export type RoastSectionJobData = z.infer<typeof RoastSectionJobDataSchema>;

export type RoastSectionWorkHandler = (
  data: unknown,
  signal: AbortSignal,
) => Promise<void>;

function shortId(id: string): string {
  return id.slice(0, 8);
}

export function createRoastSectionWorkHandler(
  deps: SectionAnalysisDeps & { versions: VersionsStore },
): RoastSectionWorkHandler {
  return async (data: unknown, signal: AbortSignal) => {
    const job = RoastSectionJobDataSchema.parse(data);
    const log = deps.log ?? ((line: string) => console.log(line));

    try {
      const version = await deps.versions.getBaseVersion(job.resumeId);
      if (!version) {
        // Deleted before the job ran, or extraction never completed —
        // nothing to analyze and nothing to fail (deleting a resume
        // must never produce stuck or failing jobs).
        log(
          `roast: resume=${shortId(job.resumeId)} has no base version — section analysis skipped`,
        );
        return;
      }
      const section = version.sections[job.sectionIndex];
      if (!section) {
        log(
          `roast: resume=${shortId(job.resumeId)} section index ${job.sectionIndex} out of range (${version.sections.length} sections) — skipped`,
        );
        return;
      }

      const findings = await analyzeSection(
        { llm: deps.llm, log },
        section,
        signal,
      );
      const counts = { critical: 0, major: 0, minor: 0 };
      for (const f of findings) {
        counts[f.severity] += 1;
      }
      // Counts only — finding text (quotes, reasons) is resume content
      // and never enters a log line (the house privacy convention).
      log(
        `roast: resume=${shortId(job.resumeId)} section=${section.kind} findings=${findings.length} (critical=${counts.critical} major=${counts.major} minor=${counts.minor})`,
      );
    } catch (err) {
      if (
        err instanceof LlmCapacityError ||
        err instanceof LlmInvalidOutputError ||
        err instanceof LlmNotConfiguredError
      ) {
        // Permanent for today: complete the job, report honestly. No
        // roast-run state exists to mark until the P2.7 lifecycle.
        log(
          `roast: resume=${shortId(job.resumeId)} section analysis failed permanently — ${err.message}`,
        );
        return;
      }
      throw err; // transient: pg-boss retries, dead-letters when out
    }
  };
}

/**
 * The dead-letter handler: retries exhausted. Nothing to mark yet (no
 * run state until P2.7) — log honestly, never throw: a dead handler
 * that throws would wedge the dead queue (the P1.8 lesson).
 */
export function createRoastSectionDeadHandler(
  deps: { log?: (line: string) => void } = {},
): RoastSectionWorkHandler {
  return async (data: unknown) => {
    const log = deps.log ?? (() => {});
    const parsed = RoastSectionJobDataSchema.safeParse(data);
    if (parsed.success) {
      log(
        `roast: section analysis failed after retries (resume=${shortId(parsed.data.resumeId)}, sectionIndex=${parsed.data.sectionIndex}) — not recorded; the roast run reports what could not be checked`,
      );
      return;
    }
    log(
      'roast: section-analysis dead-letter: job data unrecognizable — nothing to report',
    );
  };
}
