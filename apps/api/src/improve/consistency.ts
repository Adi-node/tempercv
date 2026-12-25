/**
 * P3.4 — the code check on the consistency pass.
 *
 * After a section's bullets are rewritten one by one, an LLM may reword some
 * of them (varied opening verbs, one tense, one spelling per technology).
 * Blueprint: "The AI rewrites only with facts from the profile and the
 * evidence layer." "Code scans the text for numbers, percentages and
 * technology names. Anything not in the allowed facts means the suggestion
 * is rejected and regenerated." "When a number is missing, the suggestion
 * carries a question and a placeholder."
 *
 * A rejected revision costs nothing: the rewrite it came from stays.
 */
import { findPlaceholders, type SuggestionQuestion } from '@tempercv/shared';
import { checkSuggestion } from './fact-check';
import { findBannedWords } from './style-guard';

export interface ConsistencyCandidate {
  original: string;
  suggestedText: string;
  facts: string[];
  questions: SuggestionQuestion[];
}

/** Every placeholder with its count, in a comparable order. */
const slotsOf = (text: string): string =>
  JSON.stringify(
    findPlaceholders(text)
      .map((slot) => [slot, text.split(slot).length - 1])
      .sort(),
  );

/** May `revised` replace the rewrite? */
export function acceptRevision(
  candidate: ConsistencyCandidate,
  revised: string,
): boolean {
  const { original, suggestedText, facts, questions } = candidate;
  if (
    revised.trim() === '' ||
    /[\n\r\u2028\u2029]/.test(revised) ||
    revised === suggestedText ||
    slotsOf(revised) !== slotsOf(suggestedText)
  ) {
    return false;
  }
  const holds = (suggestion: string, known: string[], source: string) =>
    checkSuggestion({ suggestion, facts: known, original: source, questions })
      .ok;
  const had = new Set(findBannedWords(suggestedText));
  return (
    // P3.6: evening out never brings in a banned word.
    findBannedWords(revised).every((word) => had.has(word)) &&
    // Nothing beyond this bullet's facts.
    holds(revised, facts, original) &&
    // The facts cover the whole entry, so also: nothing that neither the
    // rewrite nor its original says, or a sibling bullet's number moves here.
    holds(revised, [suggestedText], original) &&
    // Nothing lost.
    holds(suggestedText, [revised], revised)
  );
}
