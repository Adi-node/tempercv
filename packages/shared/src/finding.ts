import { z } from 'zod';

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
