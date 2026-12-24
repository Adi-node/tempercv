import {
  maskContactDetails,
  type ProfileSection,
  type RelevanceOutput,
  RelevanceOutputSchema,
  type RoastFinding,
  type SectionFindings,
} from '@tempercv/shared';
import type { LlmClient } from '../../llm/client';
import { loadPrompt } from '../../llm/prompts';
import { wrapResumeAsData } from '../../profile/extract';
import { findItemRef, renderSectionText } from '../analyze';

/**
 * P2.8b — "irrelevant content" (blueprint: "With a job description,
 * keyword gaps and irrelevant content are added"). The one JD finding
 * that is judgment, so the one that costs an LLM call: one call over the
 * whole resume, run only when a JD was given. Category is fixed by code
 * (unnecessary_content, the P2.1 mapping); the quote-exists check is the
 * same one every section finding passes (report.ts).
 */

export const JD_DATA_BEGIN = '<<<BEGIN_JOB_DESCRIPTION';
export const JD_DATA_END = 'END_JOB_DESCRIPTION>>>';

/** A JD is pasted text: it must not be able to close its own data block. */
const MARKER_WORDS_RE = /(?:BEGIN|END)_(?:JOB_DESCRIPTION|RESUME_DATA)/gi;

/** Contact masked (recruiter lines) and marker words removed. */
export function prepareJdForPrompt(jdText: string): string {
  return maskContactDetails(jdText, null).text.replace(MARKER_WORDS_RE, ' ');
}

const normalizeWs = (text: string): string => text.trim().replace(/\s+/g, ' ');

/**
 * Which section holds the quoted line: a whole-line match anywhere wins
 * over a substring. A quote no section holds goes to section 0, where
 * the report stage's existence check drops it and counts it.
 */
function sectionOf(sections: ProfileSection[], quote: string): number {
  const needle = normalizeWs(quote);
  const lines = sections.map((s) =>
    renderSectionText(s).split('\n').map(normalizeWs),
  );
  const exact = lines.findIndex((l) => l.includes(needle));
  if (exact !== -1) return exact;
  const partial = lines.findIndex((l) =>
    l.some((line) => line.includes(needle)),
  );
  return partial === -1 ? 0 : partial;
}

export async function analyzeRelevance(
  deps: { llm: LlmClient },
  sections: ProfileSection[],
  jdText: string,
  signal?: AbortSignal,
): Promise<SectionFindings[]> {
  if (sections.length === 0) return [];
  const out: RelevanceOutput = await deps.llm.generate({
    kind: 'roast.relevance',
    schema: RelevanceOutputSchema,
    system: loadPrompt('roast/relevance'),
    user: `${JD_DATA_BEGIN}\n${prepareJdForPrompt(jdText)}\n${JD_DATA_END}\n\n${wrapResumeAsData(
      sections.map(renderSectionText).join('\n\n'),
    )}`,
    temperature: 0,
    signal,
  });

  const bySection = new Map<number, RoastFinding[]>();
  for (const f of out.findings) {
    const index = sectionOf(sections, f.quote);
    const list = bySection.get(index) ?? [];
    list.push({
      check: 'jd.irrelevant_content',
      category: 'unnecessary_content',
      severity: f.severity,
      quote: f.quote,
      itemRef: findItemRef(sections[index], f.quote),
      neutralReason: f.reason,
      fixDirection: f.fixDirection,
    });
    bySection.set(index, list);
  }
  return [...bySection]
    .sort(([a], [b]) => a - b)
    .map(([sectionIndex, findings]) => ({ sectionIndex, findings }));
}
