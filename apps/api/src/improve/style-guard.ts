/**
 * P3.6 — the code check on the style of a rewritten bullet.
 *
 * Blueprint: "Style guard: a banned buzzword list, plain verbs, varied verb
 * starts and the user's own wording kept where it is already fine." "'No
 * change needed' is a valid answer." "Code does every check that code can do
 * exactly; the LLM only judges."
 *
 * Pure and deterministic. A false positive costs the user a refused
 * rewrite, so a word with an ordinary technical use is excepted.
 */
import { matchBuzzwords } from '../roast/checks/text';

interface Banned {
  /** The name reported back. */
  entry: string;
  pattern: RegExp;
}

const banned = (entry: string, source: string): Banned => ({
  entry,
  pattern: new RegExp(`\\b(?:${source})\\b`, 'i'),
});

/** Up to three words between a verb and the technical thing it acts on. */
const ORCHESTRATED_THINGS =
  '(?:[\\w.+/-]+\\s+){0,3}(?:containers?|pods?|microservices?|services?|workflows?|pipelines?|jobs?|dags?|clusters?|deployments?)\\b';

/**
 * Inflated verbs and filler a rewrite must not use, on top of the roast's
 * buzzwords. Nouns with a technical meaning ("test harness", "container
 * orchestration", "CPU utilization", "hackathon champion") are not matched.
 */
const INFLATED: readonly Banned[] = [
  banned(
    'leverage',
    'leverag(?:e|es|ed|ing)(?![\\s-]+(?:ratios?|loans?|buyouts?|finance|etfs?)\\b)',
  ),
  banned('utilize', 'utili[sz](?:e|es|ed|ing)'),
  banned('spearhead', 'spearhead(?:s|ed|ing)?'),
  banned(
    'orchestrate',
    `orchestrat(?:e|es|ed|ing)(?!\\s+${ORCHESTRATED_THINGS})`,
  ),
  banned('revolutionize', 'revolutioni[sz](?:e|es|ed|ing)|revolutionary'),
  banned(
    'synergize',
    'synergi[sz](?:e|es|ed|ing)|synergies|synergistic(?:ally)?',
  ),
  // The noun ("test harness", "test harnesses") is fine.
  banned(
    'harness',
    '(?<!\\b(?:wire|wiring|cable)[\\s-])(?:harnessed|harnessing)|harness(?=\\s+(?:the|its|their|our|your)\\b)',
  ),
  // The nouns "pioneer" and "champion" are fine.
  banned('pioneer', 'pioneer(?:ed|ing)'),
  banned('champion', 'champion(?:ed|ing)'),
  banned('empower', 'empower(?:s|ed|ing)?'),
  banned('facilitate', 'facilitat(?:e|es|ed|ing)'),
  banned(
    'elevate',
    'elevat(?:e|es|ed|ing)(?![\\s-]+(?:privileges?|permissions?|access|roles?)\\b)',
  ),
  banned('supercharge', 'supercharg(?:e|es|ed|ing)'),
  banned('turbocharge', 'turbocharg(?:e|es|ed|ing)'),
  banned('unleash', 'unleash(?:es|ed|ing)?'),
  banned('delve', 'delv(?:e|es|ed|ing)'),
  banned('seamless', 'seamless(?:ly)?'),
  banned('cutting-edge', 'cutting[\\s-]edge'),
  banned('state-of-the-art', 'state[\\s-]of[\\s-]the[\\s-]art'),
  banned(
    'robust',
    'robust(?:ly)?(?![\\s-]+(?:regression|scal(?:er|ing)|optimi[sz]ation|estimat(?:ion|ors?)|statistics|standard\\s+errors?|control)\\b)',
  ),
  banned('groundbreaking', 'ground[\\s-]?breaking'),
  banned('game-changing', 'game[\\s-]chang(?:ing|er)'),
  banned('world-class', 'world[\\s-]class'),
  banned('best-in-class', 'best[\\s-]in[\\s-]class'),
  banned('transformative', 'transformative'),
  banned('impactful', 'impactful'),
  banned('holistic', 'holistic(?:ally)?'),
  banned('meticulous', 'meticulous(?:ly)?'),
  banned('tirelessly', 'tirelessly'),
  banned('effortlessly', 'effortless(?:ly)?'),
  banned('adeptly', 'adeptly'),
  banned('passionately', 'passionately'),
  banned('instrumental in', 'instrumental\\s+in'),
  banned('plethora', 'plethora'),
  banned('myriad', 'myriad'),
];

/**
 * The roast's buzzwords, then the inflated words, each once, in list order.
 * Placeholders and masks ([X users], [NAME]) are never read.
 */
export function findBannedWords(text: string): string[] {
  const line = text.replace(/\*\*/g, '').replace(/\[[^[\]]*\]/g, ' | ');
  return [
    ...matchBuzzwords(line),
    ...INFLATED.filter((b) => b.pattern.test(line)).map((b) => b.entry),
  ];
}

const unbolded = (text: string): string =>
  text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

/** The opening word as written, past any dash or bullet marker. */
function openingWord(line: string): string {
  const text = unbolded(line).replace(/^[\s\-–—•▪●*]+/, '');
  const [word = ''] = /^\S*/.exec(text) ?? [];
  return word.replace(/[,.;:!?]+$/, '');
}

/**
 * Blueprint: "varied verb starts". The rewrite's opening word, when the
 * rewrite changed it to one a sibling bullet already opens with. Keeping
 * the student's own opening word is never an issue.
 */
export function repeatedStart(input: {
  original: string;
  suggestion: string;
  /** Bullets of the same entry; may include the original. */
  siblings: string[];
}): string | null {
  const word = openingWord(input.suggestion);
  const lower = word.toLowerCase();
  if (word === '' || lower === openingWord(input.original).toLowerCase()) {
    return null;
  }
  // The original's opening word differs, so it can never match below.
  return input.siblings.some((s) => openingWord(s).toLowerCase() === lower)
    ? word
    : null;
}

/** What an article can stand before; "a," and "a)" are labels, not articles. */
const AFTER_ARTICLE = /^[\p{L}\p{N}[("'“‘$₹€£~.]/u;

function withoutArticles(text: string): string {
  const words = unbolded(text).replace(/\.$/, '').split(' ');
  return words
    .filter((word, i) => {
      // Capitalised mid-line it is a label or a name: "Plan A", "The Hindu".
      const article = (i === 0 ? /^(?:a|an|the)$/i : /^(?:a|an|the)$/).test(
        word,
      );
      return !(article && AFTER_ARTICLE.test(words[i + 1] ?? ''));
    })
    .join(' ')
    .replace(/\busing\b/g, 'with');
}

/** "the the", "a a": a slip the rewrite is right to fix. */
const DOUBLED_WORD = /(?<![\p{L}\p{N}])(\p{L}+)\s+\1(?![\p{L}\p{N}])/iu;

/**
 * True when the two differ only in articles, spacing, bold markers, a
 * trailing period or "with" for "using" (the model swaps them on bullets it
 * calls fine): the student's own wording should then be kept. Never when
 * the original doubles a word, since removing one is a real fix.
 */
export function isTrivialRewrite(
  original: string,
  suggestion: string,
): boolean {
  if (DOUBLED_WORD.test(unbolded(original))) return false;
  return withoutArticles(original) === withoutArticles(suggestion);
}
