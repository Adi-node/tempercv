import {
  type HeadlineKind,
  HeadlineOutputSchema,
  maskContactDetails,
  maskSections,
  type ProfileSection,
  roastSections,
} from '@tempercv/shared';
import { loadPrompt } from '../llm/prompts';
import { skeleton } from '../profile/build';
import { wrapResumeAsData } from '../profile/extract';
import {
  type EngineDeps,
  MAX_ATTEMPTS,
  plainLine,
  UnverifiedSuggestionError,
} from './engine';
import { checkSuggestion } from './fact-check';

/**
 * P3.5 — headline or summary.
 *
 * Blueprint (Feature 2): "Headline or summary | LLM | Short text based only
 * on the profile". The same code check as a bullet rewrite: a number or
 * technology the resume does not show means regenerate.
 */

/** The section a summary is applied to; the web uses the same title. */
export const SUMMARY_TITLE = 'Summary';

/** The visible, masked resume lines. An old summary is not a fact. */
export function headlineFacts(
  sections: ProfileSection[],
  name: string | null,
): string[] {
  return maskSections(roastSections(sections), name)
    .filter((s) => s.title !== SUMMARY_TITLE)
    .flatMap((section) => [
      section.title,
      ...section.items.flatMap((item) => [
        item.heading,
        item.subheading,
        // Only a graduation year: elsewhere a year can come back as a count.
        section.kind === 'education' ? item.dates : null,
        ...item.bullets,
      ]),
    ])
    .filter((line) => line !== null);
}

export async function writeHeadline(
  deps: EngineDeps,
  input: {
    kind: HeadlineKind;
    sections: ProfileSection[];
    name: string | null;
    previous: string[];
  },
): Promise<{ text: string; factsUsed: string[] }> {
  const facts = headlineFacts(input.sections, input.name);
  const previous = input.previous.map(
    (p) => maskContactDetails(plainLine(p), input.name).text,
  );
  const haystack = facts.map(skeleton);
  let rejected: string[] = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const out = await deps.llm.generate({
      kind: 'improve.headline',
      schema: HeadlineOutputSchema,
      system: loadPrompt('improve/headline'),
      user: `WRITE: ${input.kind.toUpperCase()}\n${wrapResumeAsData(
        [
          ...facts,
          ...(previous.length ? ['', 'AVOID REPEATING:', ...previous] : []),
          ...(rejected.length ? ['', 'NOT ALLOWED:', ...rejected] : []),
        ].join('\n'),
      )}`,
      temperature: previous.length || rejected.length ? 0.7 : 0.2,
    });
    const text = plainLine(out.text);
    const check = checkSuggestion({
      suggestion: text,
      facts,
      original: '',
      questions: [],
    });
    if (check.ok && text !== '' && text.length <= 600) {
      return {
        text,
        factsUsed: out.factsUsed.filter((fact) => {
          const needle = skeleton(fact);
          return needle !== '' && haystack.some((h) => h.includes(needle));
        }),
      };
    }
    rejected = check.rejected;
    deps.log?.(
      `improve: headline attempt ${attempt} rejected (${rejected.length} unsupported)`,
    );
  }
  throw new UnverifiedSuggestionError();
}
