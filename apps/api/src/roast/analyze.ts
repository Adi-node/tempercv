import type {
  ProfileSection,
  ProfileSectionKind,
  RoastFinding,
  SectionAnalysisOutput,
} from '@tempercv/shared';
import { SectionAnalysisOutputSchema } from '@tempercv/shared';
import type { LlmClient } from '../llm/client';
import { loadPrompt, roastPromptKind } from '../llm/prompts';
import { wrapResumeAsData } from '../profile/extract';

/**
 * P2.3 — the section-analysis engine stage (blueprint, "How the engine
 * runs": "Section analysis: one LLM call per section, in parallel, each
 * with a written rubric tuned for freshers"). The rubric prompts live at
 * prompts/roast/<kind>/v1.md; this module renders one section's own
 * lines, wraps them in the data markers, makes the call, and maps the
 * Zod-validated output into the shared RoastFinding shape.
 *
 * Privacy chain (the P1.5 rules, unchanged here):
 *   1. The stored sections are already MASKED text — buildProfile
 *      skeleton-checks every field against the masked parse text
 *      (profile/build.ts), so nothing in a stored section can hold an
 *      email, phone, URL or the extracted name. This module never
 *      touches profile.contact at all.
 *   2. The LLM client scans the outgoing prompt and refuses to send on
 *      any detector hit — the structural gate, logged as counts.
 *
 * Division of labor with P2.4 (validation + ratings):
 *   - THIS stage guarantees the findings are Zod-valid, neutral-worded,
 *     quote-carrying and category/severity-constrained.
 *   - P2.4 verifies every quote EXISTS in the stored resume, merges
 *     duplicates, caps per section and computes the ratings. `itemRef`
 *     here is a best-effort code mapping of the quote onto the item
 *     whose field holds it — an invented quote yields null and is
 *     dropped by P2.4's existence check, never persisted.
 */

/** What one section-analysis call needs (tests inject a fake LlmClient). */
export interface SectionAnalysisDeps {
  llm: LlmClient;
  log?: (line: string) => void;
}

/**
 * The check id every finding from this stage carries — the P2.4 merge
 * and the P2.9 eval group by it.
 */
export function roastCheckId(kind: ProfileSectionKind): string {
  return `analysis.${kind}`;
}

/**
 * Render a section into the exact lines the LLM sees — and quotes from.
 * Every stored field goes in verbatim with NO decoration, so a
 * character-for-character quote always equals a stored field (or the
 * section title): no bullet dashes to strip, no labels to confuse the
 * model. Null fields are skipped; items are separated by blank lines.
 */
export function renderSectionText(section: ProfileSection): string {
  const lines: string[] = [section.title];
  for (const item of section.items) {
    lines.push('');
    if (item.heading !== null) {
      lines.push(item.heading);
    }
    if (item.subheading !== null) {
      lines.push(item.subheading);
    }
    if (item.dates !== null) {
      lines.push(item.dates);
    }
    lines.push(...item.bullets);
  }
  return lines.join('\n');
}

/**
 * Map a quoted line back onto the profile item whose field holds it —
 * the code side of "items have a stable ID, so findings can point at
 * it". The model never sees ids. Exact field equality wins over a
 * substring in an earlier item (two passes); a quote no single field
 * holds yields null — P2.4's existence check decides its fate.
 */
export function findItemRef(
  section: ProfileSection,
  quote: string,
): string | null {
  for (const item of section.items) {
    if (fieldsOf(item).some((f) => f === quote)) {
      return item.id;
    }
  }
  for (const item of section.items) {
    if (fieldsOf(item).some((f) => f.includes(quote))) {
      return item.id;
    }
  }
  return null;
}

function fieldsOf(item: ProfileSection['items'][number]): string[] {
  return [
    ...(item.heading !== null ? [item.heading] : []),
    ...(item.subheading !== null ? [item.subheading] : []),
    ...(item.dates !== null ? [item.dates] : []),
    ...item.bullets,
  ];
}

/**
 * One LLM call for one section. Low temperature per the blueprint
 * ("Analysis and judging use low temperature") — with the call seeded
 * only by the section's own lines, temperature 0 keeps "the same resume
 * gives the same roast" as true as the provider allows.
 */
export async function analyzeSection(
  deps: SectionAnalysisDeps,
  section: ProfileSection,
  signal?: AbortSignal,
): Promise<RoastFinding[]> {
  const out: SectionAnalysisOutput = await deps.llm.generate({
    kind: `roast.${section.kind}`,
    schema: SectionAnalysisOutputSchema,
    system: loadPrompt(roastPromptKind(section.kind)),
    user: wrapResumeAsData(renderSectionText(section)),
    temperature: 0,
    signal,
  });
  return out.findings.map((f) => ({
    check: roastCheckId(section.kind),
    category: f.category,
    severity: f.severity,
    quote: f.quote,
    itemRef: findItemRef(section, f.quote),
    neutralReason: f.reason,
    fixDirection: f.fixDirection,
  }));
}

/**
 * Every section in parallel (blueprint: "one LLM call per section, in
 * parallel") — Promise.all keeps result order aligned with the input
 * order, and the client's pacer is the real concurrency guard: it
 * spaces the actual HTTP requests at 8/minute no matter how many
 * promises are awaiting. The product path runs the same per-section
 * work as parallel pg-boss jobs (llm/boss.ts); this function serves
 * callers that already hold the sections in memory (the eval script,
 * tests, future report stages).
 */
export async function analyzeAllSections(
  deps: SectionAnalysisDeps,
  sections: ProfileSection[],
  signal?: AbortSignal,
  /**
   * P2.8 — called the moment one section's call resolves, with its
   * index into `sections`. Completion order is whatever the pacer
   * produced (non-deterministic by nature); the progress stream
   * reports it honestly instead of pretending an order.
   */
  onSectionDone?: (index: number) => void,
): Promise<{ section: ProfileSection; findings: RoastFinding[] }[]> {
  return Promise.all(
    sections.map(async (section, index) => {
      const findings = await analyzeSection(deps, section, signal);
      onSectionDone?.(index);
      return { section, findings };
    }),
  );
}
