import type { RoastReport, VerdictOutput } from '@tempercv/shared';
import { maskContactDetails, VerdictOutputSchema } from '@tempercv/shared';
import type { LlmClient } from '../llm/client';
import { loadPrompt } from '../llm/prompts';
import { wrapResumeAsData } from '../profile/extract';

/**
 * P2.5 — the verdict stage (blueprint, "How the engine runs": "One LLM
 * call writes the verdict and the strengths"). Engine step 6, after the
 * code-computed ratings (step 5): the call sees the FINISHED report
 * only — the four ratings and the final findings — never the resume,
 * never the sections, never the evidence rows. The prompt file
 * (prompts/roast/verdict/v1.md) owns the judgment rules; this module
 * renders the report as data and makes the call.
 *
 * Blueprint (user flow): "Read the report: a one-sentence verdict, four
 * category ratings, the top 3 problems, what is working, then the full
 * findings list" — the verdict is the one sentence, the strengths are
 * "what is working", and both are stored NEUTRAL (the tone layer (P2.6)
 * restyles wording later; the stored base is what this call returns).
 * Persistence onto roast_runs (verdict text, strengths jsonb) is
 * P2.7's — the run lifecycle creates that row — per the P2.3/P2.4
 * staging.
 *
 * Privacy chain (the P1.5 rules, unchanged): the data block holds
 * findings text that descends from the MASKED section text (P2.3
 * reasons quote nothing but masked lines; P2.1/P2.2 reasons state what
 * was searched), so it is masked by construction; the LLM client's
 * outgoing contact scan is the structural gate, logged as counts.
 * Contact never enters here — `RoastReport` does not carry it.
 *
 * Honesty (golden rule 1): the model never saw the resume, so the
 * prompt binds every strength to a problem type the findings do not
 * carry — an absence claim the report itself supports — and an empty
 * strengths array is the honest answer when everything was flagged.
 */

/** What the verdict call needs (tests inject a fake LlmClient). */
export interface VerdictDeps {
  llm: LlmClient;
  log?: (line: string) => void;
}

/** The four rating dimensions in the report's display order. */
const RATING_DIMENSIONS = [
  'impact',
  'clarity',
  'relevance',
  'structure',
] as const;

/**
 * The strengths-side code guard (golden rule 1 + "Code controls flow"):
 * a strength that names a rating dimension is a restatement of what the
 * report already shows beside the verdict — or worse, an interpretation
 * of a code rating into a resume property the model never saw ("The
 * document maintains strong clarity throughout the text"). The prompt
 * forbids it (rule 2); TWO live runs proved the model can still do it,
 * so code enforces it: the strength is dropped and counted, never
 * stored — the P1.5 invented-content precedent (drop + count, no
 * stored invention). Word-bounded, case-insensitive: "Structures the
 * projects section" and "impactful projects" are honest sentences and
 * survive; only the bare dimension words trip it.
 */
const RATING_DIMENSION_WORD = new RegExp(
  `\\b(?:${RATING_DIMENSIONS.join('|')})\\b`,
  'i',
);

/**
 * Apply the guard: keep only strengths no rating dimension names.
 * Returns the storable strengths and how many were dropped.
 */
export function guardStrengths(strengths: string[]): {
  strengths: string[];
  dropped: number;
} {
  const kept = strengths.filter((s) => !RATING_DIMENSION_WORD.test(s));
  return { strengths: kept, dropped: strengths.length - kept.length };
}

/** The findings-list line when the report found nothing wrong. */
const NO_FINDINGS_LINE = '(none — the report found no problems)';

/**
 * Render the report into the exact data the verdict call sees.
 * Deterministic: same report in, same string out ("The same resume
 * gives the same roast"). Deliberately narrow:
 * - the RATINGS as code-computed facts, labeled as such;
 * - each finding as `[severity] [category] reason` in the report's own
 *   display order;
 * - NOTHING else — no quotes (the verdict never points at a resume
 *   line, and a quote would only widen the injection surface), no fix
 *   directions (the verdict summarizes problems, not fixes), no check
 *   ids (engine-internal; the findings table has no such column).
 */
export function renderVerdictData(report: RoastReport): string {
  const lines: string[] = [
    'RATINGS (computed by code — you cannot change them):',
    ...RATING_DIMENSIONS.map((dim) => `${dim}: ${report.ratings[dim]}`),
    '',
    "FINDINGS (the report's final list, in display order):",
  ];
  if (report.findings.length === 0) {
    lines.push(NO_FINDINGS_LINE);
  } else {
    for (const finding of report.findings) {
      lines.push(
        `[${finding.severity}] [${finding.category}] ${finding.neutralReason}`,
      );
    }
  }
  // Reasons are written by code and models over public evidence too, so
  // the last word on contact details is the masker's.
  return maskContactDetails(lines.join('\n'), null).text;
}

/**
 * One LLM call for the verdict + strengths. Low temperature per the
 * blueprint ("Analysis and judging use low temperature") — the call is
 * seeded only by the report's own content, so temperature 0 keeps "the
 * same resume gives the same roast" as true as the provider allows.
 * The product path (the P2.7 run lifecycle) calls this once every
 * section job has finished and the report is built. The strengths pass
 * the code guard before returning: a rating restatement is dropped
 * and counted (log carries counts only), never stored.
 */
export async function writeVerdict(
  deps: VerdictDeps,
  report: RoastReport,
  signal?: AbortSignal,
): Promise<VerdictOutput> {
  const log = deps.log ?? (() => {});
  const raw: VerdictOutput = await deps.llm.generate({
    kind: 'roast.verdict',
    schema: VerdictOutputSchema,
    system: loadPrompt('roast/verdict'),
    user: wrapResumeAsData(renderVerdictData(report)),
    temperature: 0,
    signal,
  });
  const guarded = guardStrengths(raw.strengths);
  if (guarded.dropped > 0) {
    log(
      `verdict: dropped ${guarded.dropped} rating-restating strength(s) — code guard, counts only`,
    );
  }
  return { verdict: raw.verdict, strengths: guarded.strengths };
}
