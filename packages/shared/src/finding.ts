import { z } from 'zod';
import { ProfileSectionSchema } from './profile';

/**
 * P2 — the finding: one concrete problem the Roast reports about a resume
 * (interview findings reuse the same database table but are written by the
 * P4 judge flow, not this shape).
 *
 * Blueprint (Feature 1, "Every finding carries the same fields"):
 * | Field         | Content                                               |
 * | ------------- | ----------------------------------------------------- |
 * | Quote         | The exact resume line, checked to exist in the resume |
 * | Severity      | Critical, Major or Minor                              |
 * | Category      | See below                                             |
 * | Reason        | Why it is a problem                                   |
 * | Fix direction | One line on what to fix, with no rewrite              |
 *
 * Blueprint (Feature 1, "Finding categories"): "content (vague bullets,
 * no impact, buzzwords, passive voice), missing information (project
 * links, roles, dates), unnecessary content (objective statements,
 * hobbies, 'references available'), formatting and parse safety, and
 * errors (typos, inconsistent dates and tenses). Evidence findings add
 * skills with no proof, strong repos left off the resume and project
 * repos with no README. With a job description, keyword gaps and
 * irrelevant content are added."
 *
 * `evidence` completes the blueprint's own "Evidence findings" group as a
 * category: the three evidence-check kinds all describe a mismatch
 * between the resume's claims and what its public links actually show —
 * none of them is honestly a property of the resume's own text, so none
 * of the five text categories fits. Recorded as an implementation
 * default in plan.md; the findings table deliberately leaves category
 * unconstrained (P1.2), so no migration is involved. The two JD kinds
 * (keyword gaps, irrelevant content) arriving with a job description map
 * onto missing_information and unnecessary_content respectively.
 *
 * Tone rule (blueprint, P2.6): "Gentle / Honest (default) / Savage
 * rewrite wording only; quotes, severity and IDs stay locked; neutral
 * findings are stored" — so `neutralReason` and `fixDirection` are the
 * STORED neutral wording; a tone change rewrites them into tone_texts
 * and never re-runs analysis.
 */

export const FindingCategorySchema = z.enum([
  'content',
  'missing_information',
  'unnecessary_content',
  'formatting',
  'errors',
  'evidence',
]);
export type FindingCategory = z.infer<typeof FindingCategorySchema>;

/**
 * Severity per blueprint: Critical, Major or Minor (the findings table's
 * CHECK, migration 0001). Ratings are computed FROM these by code
 * (blueprint: "Ratings from code: Weak, OK and Strong labels are
 * computed from findings"), so every severity emitted here is a product
 * judgment. The P2 code checks (rule + evidence) emit major and minor
 * only — they find mechanical facts; `critical` is reserved for
 * LLM-judged findings (P2.3 section analysis).
 */
export const FindingSeveritySchema = z.enum(['critical', 'major', 'minor']);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

/**
 * One finding as the roast engine produces it (P2.1 rule checks, P2.2
 * evidence checks, P2.3 section analysis) — the neutral, pre-persistence
 * shape. Field names map onto the findings table (category, severity,
 * quote, item_ref, neutral_reason, fix_direction).
 */
export const RoastFindingSchema = z.object({
  /**
   * Which check produced it, e.g. 'structure.page_count' or
   * 'evidence.unproven_skills'. Engine-only: the P2.4 duplicate merge
   * and the P2.9 eval use it; the findings table has no such column, so
   * persistence drops it.
   */
  check: z.string().min(1),
  category: FindingCategorySchema,
  severity: FindingSeveritySchema,
  /**
   * "The exact resume line, checked to exist in the resume". null ONLY
   * for structural findings that have no line by nature — a missing
   * section, page count, parse health. The quote rule exists to pin
   * findings to real lines and stop invention; a structural absence
   * cannot quote a line it is about. P2.4 maps null -> '' at persistence
   * (the table's quote is NOT NULL) and the UI treats an empty quote as
   * "no line to highlight".
   */
  quote: z.string().nullable(),
  /**
   * The stable profile item id the finding points at ("items ... have a
   * stable ID, so findings and suggestions can point at it"), or null
   * when no single item owns it.
   */
  itemRef: z.string().nullable(),
  /** Why it is a problem — neutral tone, no snark at rest. */
  neutralReason: z.string().min(1),
  /** "One line on what to fix, with no rewrite" — the Roast never rewrites. */
  fixDirection: z.string().min(1),
});
export type RoastFinding = z.infer<typeof RoastFindingSchema>;

/**
 * P2.3 — the categories the SECTION ANALYSIS LLM may choose. The
 * blueprint's five TEXT categories only:
 * - `evidence` is excluded BY DESIGN: the evidence findings (unproven
 *   skills, strong repos missing, repos without README) are produced by
 *   the P2.2 code checks against real GitHub rows — the section-analysis
 *   call never sees evidence data, so it is not allowed to make
 *   evidence claims it cannot check.
 * - The two job-description kinds (keyword gaps, irrelevant content)
 *   arrive with a JD later and map onto missing_information /
 *   unnecessary_content (the P2 open-defaults decision in plan.md).
 */
const TEXT_FINDING_CATEGORIES = [
  'content',
  'missing_information',
  'unnecessary_content',
  'formatting',
  'errors',
] as const;

export const SectionAnalysisCategorySchema = z.enum(TEXT_FINDING_CATEGORIES);
export type SectionAnalysisCategory = z.infer<
  typeof SectionAnalysisCategorySchema
>;

/**
 * One finding as the section-analysis LLM returns it. Field names come
 * straight from the blueprint's finding table (Quote, Severity,
 * Category, Reason, Fix direction); `itemRef` is NOT the model's to
 * pick — it never sees item ids — code maps the quote back to the item
 * whose field holds it (apps/api/src/roast/analyze.ts).
 */
export const SectionAnalysisFindingSchema = z.object({
  /**
   * "The exact resume line" — one line copied character-for-character
   * from the section text the call was given. Whether it truly exists is
   * P2.4's code check (golden rule 2); this schema pins only the shape.
   */
  quote: z.string().min(1),
  severity: FindingSeveritySchema,
  category: SectionAnalysisCategorySchema,
  /** Why it is a problem — neutral wording; the tone layer (P2.6) restyles it. */
  reason: z.string().min(1),
  /** "One line on what to fix, with no rewrite." */
  fixDirection: z.string().min(1),
});
export type SectionAnalysisFinding = z.infer<
  typeof SectionAnalysisFindingSchema
>;

/**
 * The Zod contract for the prompts/roast/<section>/v1 calls
 * (generateObject). An empty findings array is the honest "report
 * nothing when nothing is wrong" answer — the rubric says so and the
 * schema allows it.
 */
export const SectionAnalysisOutputSchema = z.object({
  findings: z.array(SectionAnalysisFindingSchema),
});
export type SectionAnalysisOutput = z.infer<typeof SectionAnalysisOutputSchema>;

// ---------------------------------------------------------------------------
// P2.4 — the report: validated findings, the top 3, and code-computed ratings
// ---------------------------------------------------------------------------

/**
 * P2.4 — one report rating. Blueprint (Feature 1, "Category ratings are
 * Impact, Clarity, Relevance and Structure, each Weak, OK or Strong.
 * Code computes them from the severity of the findings") and the
 * non-negotiable "Ratings are computed by code from findings, never
 * chosen by the LLM". The LLM never sees this enum.
 */
export const RatingSchema = z.enum(['weak', 'ok', 'strong']);
export type Rating = z.infer<typeof RatingSchema>;

/** The four blueprint rating dimensions, in report-display order. */
export const RoastRatingsSchema = z.object({
  impact: RatingSchema,
  clarity: RatingSchema,
  relevance: RatingSchema,
  structure: RatingSchema,
});
export type RoastRatings = z.infer<typeof RoastRatingsSchema>;

/**
 * A finding as the report stage emits it. `quote` is never null here:
 * a structural finding ("no line to highlight by nature") becomes ''
 * — the mapping recorded in plan.md's open defaults (the findings
 * table's quote column is NOT NULL, and the UI treats '' as "no line
 * to highlight").
 */
export const ReportFindingSchema = RoastFindingSchema.extend({
  quote: z.string(),
});
export type ReportFinding = z.infer<typeof ReportFindingSchema>;

/**
 * What the report stage dropped, as counts only — no finding text ever
 * enters a log line (privacy house rule; the eval (P2.9) reads these
 * for the duplicate rate).
 */
export const RoastReportStatsSchema = z.object({
  /** Section-analysis findings whose quote does not exist in the text
   * that call was given (golden rule 2: invalid quotes are dropped). */
  droppedQuotes: z.number().int().min(0),
  /** Findings absorbed into a kept duplicate (the blueprint's
   * "duplicates are merged"). */
  mergedDuplicates: z.number().int().min(0),
  /** Findings dropped by the per-section cap (the blueprint's
   * "findings per section are capped"). */
  cappedFindings: z.number().int().min(0),
});
export type RoastReportStats = z.infer<typeof RoastReportStatsSchema>;

/**
 * The roast report the validation + ratings stage (P2.4) returns.
 * Blueprint (user flow): "Read the report: a one-sentence verdict, four
 * category ratings, the top 3 problems, what is working, then the full
 * findings list" — the verdict and strengths arrive at P2.5; this shape
 * carries everything code owns. P2.7 persists `findings` as rows and
 * `ratings` onto roast_runs; `topFindings` is recomputable there by the
 * same stable severity sort, so it is not a column.
 */
export const RoastReportSchema = z.object({
  ratings: RoastRatingsSchema,
  /** The "top 3 problems": at most three findings, most severe first,
   * stable within a severity (blueprint: "the top 3 are picked by
   * severity"). */
  topFindings: z.array(ReportFindingSchema),
  /** The final list the report shows, in the engine's canonical input
   * order (code checks, then per-section analysis) — the UI regroups by
   * section for display. */
  findings: z.array(ReportFindingSchema),
  stats: RoastReportStatsSchema,
});
export type RoastReport = z.infer<typeof RoastReportSchema>;

/** P2.3's per-section findings, paired with the section they came from. */
export const SectionFindingsSchema = z.object({
  /** Index into `RoastReportInput.sections` — the section the call was
   * given and its quotes are checked against. */
  sectionIndex: z.number().int().min(0),
  findings: z.array(RoastFindingSchema),
});
export type SectionFindings = z.infer<typeof SectionFindingsSchema>;

/**
 * What the report builder (apps/api/src/roast/report.ts) consumes.
 * `codeFindings` come from the P2.1/P2.2 code checks — their quotes are
 * exact substrings of stored fields or parsed lines BY CONSTRUCTION
 * (roast/checks/types.ts house rule), so the report stage does not
 * re-check them; `sectionFindings` come from the P2.3 LLM calls and
 * every quote is existence-checked against its own section's text.
 */
export const RoastReportInputSchema = z.object({
  sections: z.array(ProfileSectionSchema),
  codeFindings: z.array(RoastFindingSchema),
  sectionFindings: z.array(SectionFindingsSchema),
});
export type RoastReportInput = z.infer<typeof RoastReportInputSchema>;

// ---------------------------------------------------------------------------
// P2.5 — the verdict + strengths call
// ---------------------------------------------------------------------------

/**
 * P2.5 — the Zod contract for the prompts/roast/verdict/v1 call
 * (generateObject). Blueprint (Feature 1, "How the engine runs"):
 * "One LLM call writes the verdict and the strengths." It runs AFTER
 * the code-computed ratings (engine steps 5 -> 6) and sees the finished
 * report only — never the resume — so every strength it writes is an
 * absence claim the findings support, never a new observation.
 *
 * Field names map onto the roast_runs columns (verdict text, strengths
 * jsonb, migration 0001); persistence itself is P2.7's (the run
 * lifecycle creates the roast_runs row), per the P2.3/P2.4 staging.
 *
 * The stored wording is NEUTRAL — blueprint (tone rule): "The tone
 * layer rewrites wording only … Neutral findings are stored" — the
 * verdict and strengths are the stored neutral base the tone layer
 * (P2.6) restyles later, never a re-run of the analysis.
 */
export const VerdictOutputSchema = z.object({
  /**
   * Blueprint (user flow): "a one-sentence verdict". Sentence-ness is
   * presentation and stays the prompt's job — code cannot validate it
   * honestly (abbreviations, decimals). The schema pins the data rule:
   * one trimmed non-empty string; whitespace-only fails validation and
   * takes the client's one-retry path.
   */
  verdict: z.string().trim().min(1),
  /**
   * "what is working". Phrased as what the report shows (a problem
   * type no finding carries) — the model never saw the resume, so an
   * empty array is the honest answer when everything was flagged, the
   * strengths-side mirror of "Report nothing when nothing is wrong."
   */
  strengths: z.array(z.string().trim().min(1)),
});
export type VerdictOutput = z.infer<typeof VerdictOutputSchema>;

// ---------------------------------------------------------------------------
// P2.6 — the tone layer
// ---------------------------------------------------------------------------

/**
 * Blueprint (Feature 1): "Three tones: Gentle, Honest (default),
 * Savage." HONEST IS THE STORED NEUTRAL WORDING (P2.5 and the section
 * rubrics write plain, direct, honest text) — choosing it needs no
 * call. Only gentle and savage are rewrites; they are the keys of
 * roast_runs/findings tone_texts.
 */
export const ToneSchema = z.enum(['gentle', 'honest', 'savage']);
export type Tone = z.infer<typeof ToneSchema>;

export const RewriteToneSchema = z.enum(['gentle', 'savage']);
export type RewriteTone = z.infer<typeof RewriteToneSchema>;

/**
 * The Zod contract for the prompts/roast/tone/v1 call. Blueprint:
 * "The tone layer rewrites wording only. Quotes, severity and IDs stay
 * locked." So the model returns wording ONLY: the finding `id` is the
 * index code handed it (echoed so code can match, never trusted to
 * add or reorder), and no quote, severity or category field exists
 * in the contract at all.
 */
export const ToneRewriteOutputSchema = z.object({
  verdict: z.string().trim().min(1),
  strengths: z.array(z.string().trim().min(1)),
  findings: z.array(
    z.object({
      id: z.number().int().min(0),
      reason: z.string().trim().min(1),
      fixDirection: z.string().trim().min(1),
    }),
  ),
});
export type ToneRewriteOutput = z.infer<typeof ToneRewriteOutputSchema>;

/** One finding's wording in one tone (a tone_texts entry). */
export const ToneFindingTextSchema = z.object({
  reason: z.string().min(1),
  fixDirection: z.string().min(1),
});
export type ToneFindingText = z.infer<typeof ToneFindingTextSchema>;

/**
 * What the tone layer returns for one rewrite tone, aligned
 * index-for-index with the report's findings: same length, same order,
 * so identity (id) is positional and cannot drift. Every entry is
 * either the validated rewrite or the neutral wording (fallback).
 */
export const ToneTextsSchema = z.object({
  tone: RewriteToneSchema,
  verdict: z.string().min(1),
  strengths: z.array(z.string().min(1)),
  findings: z.array(ToneFindingTextSchema),
});
export type ToneTexts = z.infer<typeof ToneTextsSchema>;
