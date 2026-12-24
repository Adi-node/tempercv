import type {
  RewriteTone,
  RoastReport,
  ToneRewriteOutput,
  ToneTexts,
  VerdictOutput,
} from '@tempercv/shared';
import { maskContactDetails, ToneRewriteOutputSchema } from '@tempercv/shared';
import type { LlmClient } from '../llm/client';
import { loadPrompt } from '../llm/prompts';
import { wrapResumeAsData } from '../profile/extract';

/**
 * P2.6 — the tone layer (blueprint engine step 7): "The tone layer
 * rewrites wording only. Quotes, severity and IDs stay locked. Neutral
 * findings are stored, so changing the tone does not re-run the
 * analysis." Honest (the default) IS the stored neutral wording — no
 * call. Gentle and savage are ONE call each over the report's
 * wording: verdict, strengths, and every finding's reason + fix
 * direction. The caller (P2.7) stores the result in tone_texts, so a
 * tone is rewritten at most once per run.
 *
 * What is locked is locked by CONTRACT AND CODE, not by trusting the
 * prompt: the call never receives quotes, severity or category, and
 * the output schema has no field for them; the result is rebuilt
 * positionally from the report's own findings, so identity cannot
 * drift. Code then validates each rewrite and falls back to the
 * neutral wording where the model misbehaved (golden rule 1).
 */

export interface ToneDeps {
  llm: LlmClient;
  log?: (line: string) => void;
}

/** The neutral wording the report was stored with, shaped as tone texts. */
export interface NeutralWording {
  verdict: string;
  strengths: string[];
}

/** Digit runs, with thousands separators and decimals kept whole. */
const NUMBER_RE = /\d+(?:[.,]\d+)*/g;

function numbersIn(text: string): string[] {
  return text.match(NUMBER_RE) ?? [];
}

/**
 * Invention guard: a rewrite may only use numbers its neutral source
 * already holds ("A missing number becomes a question ..., never a
 * guess" — a tone pass must not mint a figure either). Pure; compares
 * as multiset-free set membership, since tone may repeat or drop a
 * number but never add one.
 */
export function introducesNumber(neutral: string, rewrite: string): boolean {
  const allowed = new Set(numbersIn(neutral));
  return numbersIn(rewrite).some((n) => !allowed.has(n));
}

/**
 * Render exactly what the tone call sees. Findings appear as
 * `id`, reason and fix direction — NO quote, severity, category, check
 * or itemRef: nothing locked is in the call to be changed, and a quote
 * would only widen the injection surface. The verdict and strengths are
 * the neutral wording from P2.5. The ratings are NOT included: they
 * are not wording.
 */
export function renderToneData(
  report: RoastReport,
  neutral: NeutralWording,
): string {
  const lines: string[] = ['VERDICT:', neutral.verdict, '', 'STRENGTHS:'];
  if (neutral.strengths.length === 0) lines.push('(none)');
  else for (const s of neutral.strengths) lines.push(`- ${s}`);
  lines.push('', 'FINDINGS:');
  if (report.findings.length === 0) lines.push('(none)');
  report.findings.forEach((f, id) => {
    lines.push(
      `id ${id}`,
      `reason: ${f.neutralReason}`,
      `fix: ${f.fixDirection}`,
      '',
    );
  });
  // Same last-line masking as the verdict call.
  return maskContactDetails(lines.join('\n').trimEnd(), null).text;
}

/**
 * Rebuild the tone texts from the model's output, positionally, with
 * code-side validation. Pure and exported for tests. Falls back to the
 * neutral wording per item when the model: omitted an id, returned an
 * unknown or duplicate id (ignored), or introduced a number. Returns
 * counts only for the log.
 */
export function assembleToneTexts(
  tone: RewriteTone,
  report: RoastReport,
  neutral: NeutralWording,
  out: ToneRewriteOutput,
): { texts: ToneTexts; fallbacks: number } {
  let fallbacks = 0;
  const byId = new Map<number, ToneRewriteOutput['findings'][number]>();
  for (const f of out.findings) {
    if (f.id >= report.findings.length || byId.has(f.id)) continue;
    byId.set(f.id, f);
  }
  const pick = (neutralText: string, rewrite: string | undefined): string => {
    if (rewrite === undefined || introducesNumber(neutralText, rewrite)) {
      fallbacks += 1;
      return neutralText;
    }
    return rewrite;
  };
  const findings = report.findings.map((f, id) => {
    const r = byId.get(id);
    return {
      reason: pick(f.neutralReason, r?.reason),
      fixDirection: pick(f.fixDirection, r?.fixDirection),
    };
  });
  const verdict = pick(neutral.verdict, out.verdict);
  // Strengths: aligned by position only when the count is unchanged —
  // a different count means the model added or dropped a claim, so the
  // neutral list stands whole.
  let strengths = neutral.strengths;
  if (out.strengths.length === neutral.strengths.length) {
    strengths = neutral.strengths.map((s, i) => pick(s, out.strengths[i]));
  } else {
    fallbacks += 1;
  }
  return { texts: { tone, verdict, strengths, findings }, fallbacks };
}

/**
 * One LLM call that restyles the report's wording into `tone`.
 * Temperature is low (0.2): wording variety is the point of a tone,
 * but the result is stored in tone_texts so it is made once per run.
 * An empty report (no findings) still restyles the verdict/strengths.
 */
export async function rewriteTone(
  deps: ToneDeps,
  tone: RewriteTone,
  report: RoastReport,
  verdict: VerdictOutput,
  signal?: AbortSignal,
): Promise<ToneTexts> {
  const log = deps.log ?? (() => {});
  const neutral: NeutralWording = {
    verdict: verdict.verdict,
    strengths: verdict.strengths,
  };
  // Savage keeps the strengths verbatim and never sends them: they are
  // absence claims, and any added wit is a claim nobody checked.
  const sent: NeutralWording =
    tone === 'savage' ? { ...neutral, strengths: [] } : neutral;
  const out = await deps.llm.generate({
    kind: 'roast.tone',
    schema: ToneRewriteOutputSchema,
    system: loadPrompt('roast/tone'),
    user: `TONE: ${tone}\n${wrapResumeAsData(renderToneData(report, sent))}`,
    temperature: 0.2,
    signal,
  });
  const { texts, fallbacks } = assembleToneTexts(tone, report, sent, out);
  if (fallbacks > 0) {
    log(
      `tone(${tone}): ${fallbacks} wording(s) fell back to neutral — code guard, counts only`,
    );
  }
  return {
    ...texts,
    strengths: tone === 'savage' ? neutral.strengths : texts.strengths,
  };
}
