import { TailorExplanationSchema } from '@tempercv/shared';
import { loadPrompt } from '../llm/prompts';
import { wrapResumeAsData } from '../profile/extract';
import { findSkillLabels } from '../roast/jd/keywords';
import { type EngineDeps, plainLine } from './engine';

/**
 * P3.5 — "Code scores relevance, one LLM call explains". The call sees only
 * the matched keywords and the moves; code drops an explanation that names a
 * technology or number neither holds.
 */

export function codeExplanation(matched: string[], moves: string[]): string {
  if (moves.length === 0) {
    return 'Your order already puts the most relevant work first, so nothing was moved.';
  }
  return `Projects and bullets that show ${matched.join(', ')} were moved up.`;
}

export async function explainTailoring(
  deps: EngineDeps,
  input: { matched: string[]; moves: string[] },
): Promise<string> {
  const data = [
    `Matched keywords: ${input.matched.join(', ')}`,
    ...input.moves,
  ].join('\n');
  const { explanation } = await deps.llm.generate({
    kind: 'improve.tailor',
    schema: TailorExplanationSchema,
    system: loadPrompt('improve/tailor'),
    user: wrapResumeAsData(data),
    temperature: 0.2,
  });
  const text = plainLine(explanation);
  const known = findSkillLabels([data]);
  const numbers: string[] = data.match(/\d+/g) ?? [];
  const added =
    [...findSkillLabels([text])].some((label) => !known.has(label)) ||
    (text.match(/\d+/g) ?? []).some((n) => !numbers.includes(n));
  if (added) throw new Error('the explanation added something');
  return text;
}
