import type {
  ReportFinding,
  RewriteTone,
  RoastRatings,
  ToneFindingText,
  ToneTexts,
} from '@tempercv/shared';

/**
 * P2.7 — the roast_runs / findings persistence seam (house convention:
 * pg implementation is real, the in-memory one keeps service tests off
 * Postgres). Findings are stored NEUTRAL; tone rewrites sit beside them
 * (findings.tone_texts, roast_runs.tone_texts) so a tone change never
 * re-runs the analysis.
 */

export type RoastRunStatus = 'running' | 'complete' | 'failed';

export interface StoredFinding {
  id: string;
  category: string;
  severity: 'critical' | 'major' | 'minor';
  /** '' = no line to highlight (structural finding). */
  quote: string;
  itemRef: string | null;
  neutralReason: string;
  fixDirection: string;
  toneTexts: Partial<Record<RewriteTone, ToneFindingText>>;
}

export interface StoredRoastRun {
  id: string;
  versionId: string;
  status: RoastRunStatus;
  inputHash: string;
  promptVersion: string;
  ratings: RoastRatings | null;
  verdict: string | null;
  strengths: string[] | null;
  toneTexts: Partial<
    Record<RewriteTone, { verdict: string; strengths: string[] }>
  >;
  /** In the report's canonical order. */
  findings: StoredFinding[];
}

export interface CompletedRoast {
  ratings: RoastRatings;
  verdict: string;
  strengths: string[];
  findings: ReportFinding[];
}

export interface RoastRunsStore {
  /** The running-or-complete run for this exact input, if any. */
  findByHash(
    versionId: string,
    inputHash: string,
  ): Promise<StoredRoastRun | null>;
  /**
   * Create the run, or — when a concurrent request got there first —
   * return that run with created=false (the unique cache index).
   */
  createRun(
    versionId: string,
    inputHash: string,
    promptVersion: string,
    /** The job_descriptions row this run was analyzed against, if any. */
    jdId?: string | null,
  ): Promise<{ run: StoredRoastRun; created: boolean }>;
  /** Persist findings + ratings + verdict and mark the run complete. */
  completeRun(runId: string, result: CompletedRoast): Promise<void>;
  failRun(runId: string): Promise<void>;
  /** Store one tone's rewrites (positional over the run's findings). */
  saveToneTexts(runId: string, texts: ToneTexts): Promise<void>;
  getRun(runId: string): Promise<StoredRoastRun | null>;
  /** P3.1 — the newest complete run of a version: the editor's badges. */
  latestComplete(versionId: string): Promise<StoredRoastRun | null>;
}
