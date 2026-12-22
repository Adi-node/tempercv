import { z } from 'zod';
import {
  FindingCategorySchema,
  FindingSeveritySchema,
  RoastRatingsSchema,
  ToneFindingTextSchema,
} from './finding';

/**
 * P2.8 — the Roast UI's HTTP + SSE contract. The engine stages
 * (P2.3–P2.7) are wired to the browser here: start, progress, report,
 * tone.
 *
 * Blueprint (Feature 1, user flow): "Optionally paste a job
 * description and choose a tone" / "Watch progress stream in:
 * formatting, GitHub, then each section" / "Read the report: a
 * one-sentence verdict, four category ratings, the top 3 problems,
 * what is working, then the full findings list."
 *
 * House rules carried by these shapes:
 * - Findings are stored NEUTRAL (P2.7); tone rewrites sit beside them,
 *   so the response ships both and the UI picks — a tone change never
 *   re-runs the analysis.
 * - `quote: ''` means "no line to highlight" (P2.4: structural
 *   findings carry no quote by nature).
 * - topFindings is recomputed at read time (P2.4 decision), so the
 *   response ships ids into its own findings list, never a duplicate
 *   copy of the objects.
 */

/**
 * The optional job description's length cap. A paste is a posting, not
 * a book: 20,000 characters is ~4 printed pages, far beyond any real
 * JD, and keeps the cache key's input bounded.
 */
export const ROAST_JD_MAX_LENGTH = 20000;

/** POST /:id/roast body. Tone defaults to 'honest' server-side. */
export const RoastStartRequestSchema = z.object({
  tone: z.enum(['gentle', 'honest', 'savage']).optional(),
  jdText: z.string().trim().max(ROAST_JD_MAX_LENGTH).optional().nullable(),
});
export type RoastStartRequest = z.infer<typeof RoastStartRequestSchema>;

export const RoastRunStatusSchema = z.enum(['running', 'complete', 'failed']);
export type RoastRunStatus = z.infer<typeof RoastRunStatusSchema>;

/**
 * The engine stages in blueprint order ("formatting, GitHub, then
 * each section", then the verdict, then the requested tone).
 * `failed` and `interrupted` never come from the live engine — the
 * SSE stream uses them for a run that ended badly or was cut short by
 * a process restart.
 */
export const RoastProgressStageSchema = z.enum([
  'formatting',
  'evidence',
  'sections',
  'verdict',
  'tone',
  'done',
  'failed',
  'interrupted',
]);
export type RoastProgressStage = z.infer<typeof RoastProgressStageSchema>;

/** One live stage of a running roast. */
export const RoastProgressSchema = z.object({
  stage: RoastProgressStageSchema,
  /** A human line — the UI shows exactly this, never a gloss. */
  message: z.string().min(1),
  /** Present from the 'sections' stage on: how many sections exist. */
  sectionsTotal: z.number().int().min(0).optional(),
  /** Present from the 'sections' stage on: indexes into the profile's sections, in completion order. */
  sectionsDone: z.array(z.number().int().min(0)).optional(),
});
export type RoastProgress = z.infer<typeof RoastProgressSchema>;

/** The SSE event: run status plus the stage detail while one is known. */
export const RoastProgressEventSchema = z.object({
  run: z.object({
    id: z.string().uuid(),
    status: RoastRunStatusSchema,
  }),
  /** Present while a stage is known (live, or the terminal stage). */
  progress: RoastProgressSchema.optional(),
  /** Always present: the honest one-line state of the run. */
  message: z.string().min(1),
});
export type RoastProgressEvent = z.infer<typeof RoastProgressEventSchema>;

/** The run-level wording stored for one rewrite tone (P2.6). */
export const RoastRunToneTextSchema = z.object({
  verdict: z.string().min(1),
  strengths: z.array(z.string().min(1)),
});
export type RoastRunToneText = z.infer<typeof RoastRunToneTextSchema>;

/**
 * One finding as the report serves it: the stored neutral wording
 * with the tone rewrites beside it, never replacing it.
 */
export const RoastFindingResponseSchema = z.object({
  id: z.string().uuid(),
  severity: FindingSeveritySchema,
  category: FindingCategorySchema,
  /** '' = no line to highlight (a structural finding). */
  quote: z.string(),
  itemRef: z.string().nullable(),
  /** The neutral reason — the default wording. */
  reason: z.string().min(1),
  fixDirection: z.string().min(1),
  toneTexts: z.object({
    gentle: ToneFindingTextSchema.optional(),
    savage: ToneFindingTextSchema.optional(),
  }),
});
export type RoastFindingResponse = z.infer<typeof RoastFindingResponseSchema>;

/** The complete roast report as the UI reads it. */
export const RoastReportResponseSchema = z.object({
  ratings: RoastRatingsSchema,
  /** The neutral verdict — one sentence by contract (P2.5). */
  verdict: z.string().min(1),
  /** Absence claims only (P2.5); empty is the honest "nothing working". */
  strengths: z.array(z.string().min(1)),
  /** The final findings in canonical order — what the report shows is what scored it. */
  findings: z.array(RoastFindingResponseSchema),
  /** The top 3 by severity: ids into `findings`, recomputed at read time. */
  topFindingIds: z.array(z.string().uuid()),
  /** The run-level rewrites per tone, when stored. */
  toneTexts: z.object({
    gentle: RoastRunToneTextSchema.optional(),
    savage: RoastRunToneTextSchema.optional(),
  }),
});
export type RoastReportResponse = z.infer<typeof RoastReportResponseSchema>;

/**
 * GET/POST /:id/roast responses: the run plus whichever side of it
 * exists right now (progress while running, report when complete).
 */
export const RoastRunResponseSchema = z.object({
  resume: z.object({ id: z.string().uuid() }),
  run: z.object({
    id: z.string().uuid(),
    status: RoastRunStatusSchema,
    /** True when this response was served from cache — free (P2.7). */
    cached: z.boolean().optional(),
  }),
  progress: RoastProgressSchema.optional(),
  report: RoastReportResponseSchema.optional(),
});
export type RoastRunResponse = z.infer<typeof RoastRunResponseSchema>;
