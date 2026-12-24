/**
 * P3.3 — placeholders for missing numbers. Blueprint: "When a number is
 * missing, the suggestion carries a question and a placeholder. The user's
 * answer is written straight into the bullet and the profile."
 *
 * A placeholder is a bracketed slot: a capital X for the missing value,
 * optionally followed by its unit — "[X users]", "[X%]", "[X ms]", "[X]".
 * "[Xcode]" (a letter right after the X) and the contact masks are not.
 */

/** Global: use only with `match`, `matchAll` and `replace`. */
const PLACEHOLDER_RE = /\[X(?!\p{L})[^[\]\n]{0,39}\]/gu;

/** Distinct placeholders in order of appearance. */
export function findPlaceholders(text: string): string[] {
  return [...new Set(text.match(PLACEHOLDER_RE) ?? [])];
}

const UNIT_PARTS = /\p{L}+|\p{N}+(?:[.,]\p{N}+)*|[^\s\p{L}\p{N}]/gu;

/** A word as compared between an answer and a unit: "percent" is "%". */
function normal(part: string): string {
  const lower = part.toLowerCase();
  if (lower === 'percent') return '%';
  return lower.length > 2 ? lower.replace(/s$/, '') : lower;
}

/** The answer followed by whatever part of the unit it does not already say. */
function withUnit(answer: string, unit: string): string {
  const unitParts = [...unit.matchAll(UNIT_PARTS)];
  if (unitParts.length === 0) return answer;
  const said = (answer.match(UNIT_PARTS) ?? []).map(normal);
  const wanted = unitParts.map((m) => normal(m[0]));

  // "200 ms" into "[X ms latency]": keep only " latency".
  for (let k = Math.min(said.length, wanted.length); k > 0; k--) {
    if (wanted.slice(0, k).every((w, i) => w === said[said.length - k + i])) {
      const last = unitParts[k - 1];
      return answer + unit.slice(last.index + last[0].length);
    }
  }
  // "200 users" into "[X daily users]" or "[X+ users]": it says it already.
  if (said.includes(wanted[wanted.length - 1])) return answer;
  return answer + unit;
}

/**
 * Write the user's answers into the text, keyed by the whole placeholder.
 * A blank or missing answer leaves its placeholder in place.
 */
export function fillPlaceholders(
  text: string,
  answers: Record<string, string>,
): string {
  // A function replacement, so "$" in an answer stays literal.
  return text.replace(PLACEHOLDER_RE, (slot) => {
    const answer = Object.hasOwn(answers, slot) ? answers[slot].trim() : '';
    return answer ? withUnit(answer, slot.slice(2, -1)) : slot;
  });
}
