/**
 * P3.3 — the code check on a rewritten bullet.
 *
 * Blueprint: "The AI rewrites only with facts from the profile and the
 * evidence layer." "Every suggestion lists the facts it used. Code scans the
 * text for numbers, percentages and technology names. Anything not in the
 * allowed facts means the suggestion is rejected and regenerated." "When a
 * number is missing, the suggestion carries a question and a placeholder."
 *
 * Names and technologies may come from any allowed fact. Numbers, and what
 * they count, may come only from the number sources: a sibling bullet's
 * "500 users" is not this bullet's.
 *
 * Pure and deterministic. Over-rejection costs one regeneration;
 * under-rejection puts an invented fact on a resume, so unsure means reject.
 */
import { CONTACT_PLACEHOLDERS, findPlaceholders } from '@tempercv/shared';
import { findSkillLabels } from '../roast/jd/keywords';

export interface FactCheckInput {
  /** The rewritten bullet from the LLM. */
  suggestion: string;
  /** Every text line the model was given as facts (includes the original). */
  facts: string[];
  /**
   * The only lines, besides the original, that numbers may come from.
   * Left out: every fact (a summary is about the whole resume).
   */
  numberFacts?: string[];
  /** The original bullet being rewritten. */
  original: string;
  /** Placeholders the model asked questions about. */
  questions: { placeholder: string; question: string }[];
}

interface Token {
  text: string;
  lower: string;
  /** First word of a sentence. */
  first: boolean;
}

/**
 * Words ("Node.js", ".NET", "C++", "500+", "1,00,000"), then single symbols.
 * Hyphens and slashes separate words.
 */
const TOKEN_RE =
  /\d{1,3}(?:,\d{2,3})*,\d{3}(?!\d)(?:\.\d+)?\p{L}*\+?|(?:(?<![\p{L}\p{N}])\.(?=[\p{L}\p{N}]))?[\p{L}\p{M}\p{N}]+(?:[.'’_&][\p{L}\p{M}\p{N}]+)*[+#]*|\S/gu;

function normalize(text: string): string {
  // NFKC folds full-width digits; format characters can split a name.
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '');
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let first = true;
  let end = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const word = m[0];
    const gap = text.slice(end, m.index);
    end = m.index + word.length;
    if (gap.includes('\n')) first = true;
    const isWord = /[\p{L}\p{N}]/u.test(word);
    tokens.push({
      text: word,
      lower: word.toLowerCase(),
      first: isWord && first,
    });
    if (isWord) first = false;
    else if (/[.!?;•]/.test(word) && /^(?:\s|$)/.test(text.slice(end, end + 1)))
      first = true;
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

const SMALL = new Map(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
    .split(' ')
    .map((word, value) => [word, value]),
);
const TENS = new Map(
  'twenty thirty forty fifty sixty seventy eighty ninety'
    .split(' ')
    .map((word, i) => [word, (i + 2) * 10]),
);
const SCALES = new Map([
  ['dozen', 12],
  ['hundred', 100],
  ['thousand', 1e3],
  ['lakh', 1e5],
  ['million', 1e6],
  ['crore', 1e7],
  ['billion', 1e9],
]);
/** Magnitude claims with no digit form: the facts must say the same. */
const VAGUE = new Map([
  ['tens', 'tens'],
  ['dozens', 'dozens'],
  ['hundreds', 'hundreds'],
  ['thousands', 'thousands'],
  ['lakhs', 'lakhs'],
  ['millions', 'millions'],
  ['crores', 'crores'],
  ['billions', 'billions'],
  ['couple', 'couple'],
  ['half', 'half'],
  ['halve', 'half'],
  ['halves', 'half'],
  ['halved', 'half'],
  ['halving', 'half'],
  ['quarter', 'quarter'],
]);
const MULTIPLIERS = new Map<string, number>(
  (
    [
      [2, 'twice double doubles doubled doubling twofold'],
      [3, 'thrice triple triples tripled tripling threefold'],
      [4, 'quadruple quadruples quadrupled quadrupling fourfold'],
      [5, 'fivefold'],
      [10, 'tenfold'],
      [100, 'hundredfold'],
    ] as const
  ).flatMap(([n, words]) => words.split(' ').map((w) => [w, n] as const)),
);

const NUMERAL = /^(\d[\d,]*(?:\.\d+)?|\.\d+)(\p{L}*)(\+?)$/u;
/** Letter suffixes that leave a token a number rather than a name. */
const SUFFIX =
  /^(?:|k|K|M|B|mn|bn|x|X|ms|s|sec|secs|min|mins|h|hr|hrs|d|KB|MB|GB|TB|fps|st|nd|rd|th|am|pm)$/;
const SUFFIX_SCALE: Record<string, number> = {
  k: 1e3,
  K: 1e3,
  M: 1e6,
  mn: 1e6,
  B: 1e9,
  bn: 1e9,
};

function isNumeral(token: string): boolean {
  const m = NUMERAL.exec(token);
  return m !== null && SUFFIX.test(m[2]);
}

/** "one of", "one-page", "no one": English, not a count. */
function isOrdinaryOne(tokens: Token[], i: number): boolean {
  const next = tokens[i + 1]?.lower;
  if (next === 'of' || next === 'another') return true;
  if (next === '-') {
    return /^(?:page|stop|click|way|to|on|off|size|time)$/.test(
      tokens[i + 2]?.lower ?? '',
    );
  }
  return /^(?:no|each|which|every|any|this|that)$/.test(
    tokens[i - 1]?.lower ?? '',
  );
}

interface Claim {
  /** Comparable form: "n:500", "p+:40", "x:2", "w:dozens". */
  key: string;
  /** As written, for the rejection message. */
  shown: string;
  /** A bare count and what it counts: "4 member". */
  pair?: string;
  /** The counted word as written. */
  counted?: string;
}

interface Quantity {
  value: string;
  /** Index after the last token used. */
  next: number;
  plus: boolean;
  multiplier: boolean;
  ordinal: boolean;
}

const scaled = (value: number) => String(Math.round(value * 1e6) / 1e6);

/** A numeral or number words starting at `i`, with any scale word. */
function readQuantity(tokens: Token[], i: number): Quantity | null {
  const token = tokens[i];
  let j = i + 1;
  let value: string;
  let plus = false;
  let multiplier = false;
  let ordinal = false;

  const numeral = isNumeral(token.text) ? NUMERAL.exec(token.text) : null;
  if (numeral) {
    const [, digits, suffix] = numeral;
    plus = numeral[3] === '+';
    // Decimals stay as written: "OAuth 2.0" does not allow "2 projects".
    value = digits.replace(/,/g, '').replace(/^\./, '0.');
    if (Object.hasOwn(SUFFIX_SCALE, suffix)) {
      value = scaled(Number(value) * SUFFIX_SCALE[suffix]);
    }
    if (suffix === 'x' || suffix === 'X') multiplier = true;
    if (/^(?:st|nd|rd|th)$/.test(suffix)) {
      ordinal = true;
      value += suffix;
    }
  } else {
    const word = token.lower;
    let n = SMALL.get(word) ?? TENS.get(word);
    if (n === undefined) {
      n = SCALES.get(word);
      if (n === undefined) return null;
    } else {
      if (word === 'one' && isOrdinaryOne(tokens, i)) return null;
      if (TENS.has(word)) {
        const k = tokens[j]?.lower === '-' ? j + 1 : j;
        const unit = SMALL.get(tokens[k]?.lower ?? '');
        if (unit !== undefined && unit > 0 && unit < 10) {
          n += unit;
          j = k + 1;
        }
      }
    }
    value = String(n);
  }

  while (!multiplier && !ordinal) {
    const scale = SCALES.get(tokens[j]?.lower ?? '');
    if (scale === undefined) break;
    value = scaled(Number(value) * scale);
    j++;
  }
  if (tokens[j]?.text === '+' || tokens[j]?.lower === 'plus') {
    plus = true;
    j++;
  }
  return { value, next: j, plus, multiplier, ordinal };
}

/** Index after a percent sign or word at `i`, else null. */
function afterPercent(tokens: Token[], i: number): number | null {
  const word = tokens[i]?.lower;
  if (word === '%' || word === 'percent' || word === 'pct') return i + 1;
  if (word === 'per' && tokens[i + 1]?.lower === 'cent') return i + 2;
  return null;
}

/** "over 500" and "more than 500" claim as much as "500+". */
function saysMore(tokens: Token[], i: number): boolean {
  let j = i - 1;
  while (/^[~$₹€£]$/.test(tokens[j]?.text ?? '')) j--;
  const word = tokens[j]?.lower;
  if (word === 'over' || word === 'above' || word === '>') return true;
  const before = tokens[j - 1]?.lower;
  return (
    (word === 'than' && before === 'more') ||
    (word === 'of' && before === 'upwards')
  );
}

/** Words after a number that are not what it counts. */
const NOT_COUNTED = new Set(
  'a about across after against an and are as at be been before between but by during each for from had has have if in into is it its less more of off on only or out over per plus so than that the their then these this those through to under until up upon using via was were when where which while who with within without'.split(
    ' ',
  ),
);

/** One spelling for a time unit. */
const UNITS = new Map([
  ['sec', 's'],
  ['second', 's'],
  ['millisecond', 'ms'],
  ['minute', 'min'],
  ['hr', 'h'],
  ['hour', 'h'],
  ['day', 'd'],
]);

function singular(word: string): string {
  const bare = word.replace(/['’]s?$/, '');
  let out = bare;
  if (bare.length > 3 && bare.endsWith('ies')) out = `${bare.slice(0, -3)}y`;
  else if (/(?:ss|x|ch|sh)es$/.test(bare)) out = bare.slice(0, -2);
  else if (bare.length > 2 && /[^s]s$/.test(bare)) out = bare.slice(0, -1);
  return UNITS.get(out) ?? out;
}

/**
 * The word a count ending before `at` counts, hyphens closed up, or null when
 * a stopword, punctuation or the end of the line follows. In "3 to 5 members"
 * both numbers count members.
 */
function countedWord(tokens: Token[], at: number): string | null {
  let j = at;
  if (/^(?:-|–|—|to)$/.test(tokens[j]?.lower ?? '') && tokens[j + 1]) {
    j = readQuantity(tokens, j + 1)?.next ?? j;
  }
  if (tokens[j]?.text === '-') j++;
  const token = tokens[j];
  if (!token || token.first || !/^\p{L}/u.test(token.lower)) return null;
  let word = token.lower;
  while (
    tokens[j + 1]?.text === '-' &&
    /^\p{L}/u.test(tokens[j + 2]?.text ?? '')
  ) {
    j += 2;
    word += tokens[j].lower;
  }
  return NOT_COUNTED.has(word) ? null : word;
}

/** Every numeric claim. `asFacts` also records the weaker forms a fact holds. */
function claimsIn(tokens: Token[], asFacts: boolean): Claim[] {
  const claims: Claim[] = [];
  const add = (key: string, shown: string) => claims.push({ key, shown });

  for (let i = 0; i < tokens.length; i++) {
    const { lower, text } = tokens[i];
    const vague = VAGUE.get(lower);
    if (vague) {
      add(`w:${vague}`, text);
      continue;
    }
    const times = MULTIPLIERS.get(lower);
    if (times !== undefined) {
      add(`x:${times}`, text);
      continue;
    }
    const q = readQuantity(tokens, i);
    if (!q) continue;

    let next = q.next;
    let shown = tokens
      .slice(i, next)
      .map((t) => t.text)
      .join(' ');
    const plus = q.plus || saysMore(tokens, i);
    const emit = (kind: string) => {
      add(
        `${kind}${plus ? '+' : ''}:${q.value}`,
        plus && !shown.includes('+') ? `${shown} (+)` : shown,
      );
      if (asFacts && plus) add(`${kind}:${q.value}`, shown);
    };

    let percentEnd = afterPercent(tokens, next);
    // "30-40%" and "30 to 40%" make both ends percentages.
    const joiner = tokens[next]?.lower;
    let isPercent = percentEnd !== null;
    if (!isPercent && /^(?:-|–|—|to)$/.test(joiner ?? '') && tokens[next + 1]) {
      const end = readQuantity(tokens, next + 1);
      isPercent = end !== null && afterPercent(tokens, end.next) !== null;
      percentEnd = null;
    }

    const after = tokens[next]?.lower;
    const fold =
      after === 'fold' || (after === '-' && tokens[next + 1]?.lower === 'fold');
    if (isPercent) {
      shown = `${q.value}%`;
      next = percentEnd ?? next;
      if (tokens[next]?.text === '+') next++;
      emit('p');
    } else if (q.multiplier) {
      emit('x');
    } else if (after === 'x' || after === '×' || after === 'times' || fold) {
      shown = `${shown} ${fold ? 'fold' : after}`;
      next += after === '-' ? 2 : 1;
      emit('x');
      // "3 times" in the facts also holds the plain 3.
      if (asFacts) emit('n');
    } else if (q.ordinal) {
      add(`o:${q.value}`, shown);
    } else {
      emit('n');
      // "200ms" carries its unit; otherwise the next word is what is counted.
      const suffix = NUMERAL.exec(text)?.[2] ?? '';
      const counted =
        suffix !== '' && !Object.hasOwn(SUFFIX_SCALE, suffix)
          ? suffix.toLowerCase()
          : countedWord(tokens, next);
      // Not a count: a decimal ("OAuth 2.0 login") or a year before a
      // singular word ("2025 graduate").
      const notCount =
        q.value.includes('.') ||
        (/^(?:19|20)\d\d$/.test(q.value) && !counted?.endsWith('s'));
      if (counted !== null && !notCount) {
        const claim =
          claims[asFacts && plus ? claims.length - 2 : claims.length - 1];
        claim.pair = `${q.value} ${singular(counted)}`;
        claim.counted = counted;
      }
    }
    i = next - 1;
  }
  return claims;
}

// ---------------------------------------------------------------------------
// Names and technologies
// ---------------------------------------------------------------------------

/** Ordinary English that the lenient resume matching reads as a skill. */
const ENGLISH_USES = [
  /\breact(?:s|ed|ing)?\s+(?=(?:to|quickly|swiftly|fast|promptly)\b)/gi,
  /\bexpress\s+(?=(?:the|their|its|our|your|an?|ideas|complex|how)\b)/gi,
  /\bspring\s+(?=up\b)/gi,
  /\bexcel\s+(?=(?:at|in)\b)/gi,
  /\bswift\s+(?=(?:response|resolution|delivery|turnaround|feedback|action)s?\b)/gi,
  /\bspark\s+(?=(?:interest|engagement|discussion|curiosity)\b)/gi,
  /\bbootstrap(?:ped)?\s+(?=(?:the|a|an)\b)/gi,
  /(?<=\b(?:a|the|each|every|per|tree|leaf|child|worker)\s)node\b/g,
];

function skillsIn(text: string): Set<string> {
  return findSkillLabels([
    ENGLISH_USES.reduce((out, re) => out.replace(re, ' '), text),
  ]);
}

/** Resume spellings that are narrower than their skill, so never synonyms. */
const NARROWER = new Set(['ec2', 's3', 'lambda', 'ubuntu', 'debian', 'fedora']);
NARROWER.add('centos').add('shell').add('arch').add('gitlab');

const GENERIC = new Set(['API', 'APIs', 'UI', 'UX', 'I', 'e.g', 'i.e']);

function looksLikeName({ text, first }: Token): boolean {
  if (!/[\p{L}\p{N}]/u.test(text) || isNumeral(text)) return false;
  const word = text.replace(/['’]s$/, '');
  if (GENERIC.has(word)) return false;
  return (
    /.\p{Lu}/u.test(word) ||
    /[\p{N}+#._&]/u.test(word) ||
    /(?!\p{Script=Latin})\p{L}/u.test(word) ||
    (!first && /^\p{Lu}/u.test(word))
  );
}

/** Whole word, any case, simple plural or possessive either way. */
function inFacts(word: string, known: Set<string>): boolean {
  const bare = word.toLowerCase().replace(/['’]s?$/, '');
  if (known.has(bare) || known.has(`${bare}s`) || known.has(`${bare}es`)) {
    return true;
  }
  return bare.length > 3 && bare.endsWith('s') && known.has(bare.slice(0, -1));
}

/**
 * Another spelling of a skill the facts hold ("PostgreSQL" for "Postgres",
 * "SQL" from "MySQL"): a window of up to three words around the token names
 * only allowed skills, and the token is part of what names them.
 */
function isAllowedSpelling(
  tokens: Token[],
  i: number,
  allowed: Set<string>,
): boolean {
  if (NARROWER.has(tokens[i].lower)) return false;
  const join = (from: number, to: number, skip = -1) =>
    tokens
      .slice(from, to)
      .filter((_, k) => from + k !== skip)
      .map((t) => t.text)
      .join(' ');
  for (let size = 1; size <= 3; size++) {
    for (let from = Math.max(0, i - size + 1); from <= i; from++) {
      const labels = [...findSkillLabels([join(from, from + size)])];
      if (labels.length === 0 || !labels.every((l) => allowed.has(l))) continue;
      const without = findSkillLabels([join(from, from + size, i)]);
      if (labels.some((l) => !without.has(l))) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Claims with no number or name
// ---------------------------------------------------------------------------

/**
 * Size, scale and leadership claims a rewrite may keep but never add. Unlike
 * the style guard's banned words, the student's own use of one stands. Each
 * pattern is a family: "Team lead" allows "Led".
 */
const ADDED_ONLY: readonly RegExp[] = [
  /\bsignificant(?:ly)?\b/i,
  /\bsubstantial(?:ly)?\b/i,
  /\bconsiderabl[ey]\b/i,
  /\bremarkabl[ey]\b/i,
  /\bgreatly\b/i,
  /\bvastly\b/i,
  /\bdrastic(?:ally)?\b/i,
  /\bdramatic(?:ally)?\b/i,
  /\btremendous(?:ly)?\b/i,
  /\b(?:massive(?:ly)?|immensely|huge(?:ly)?)\b/i,
  /\bscal(?:able|ability)\b/i,
  /\b(?:large|massive)[\s-]scale\b|\bat[\s-]scale\b/i,
  /\bhigh(?:ly)?[\s-](?:performance|performant|traffic|throughput|available|availability|scalable)\b/i,
  /\bfault[\s-]toleran(?:t|ce)\b/i,
  /\b(?:production|enterprise|industry)[\s-](?:grade|ready|level)\b/i,
  // Not "leading to", "lead time" or an LED.
  /\b(?:led|lead(?:s|er|ers|ership)?(?![\s-]+(?:time|generation)\b)|leading(?!\s+to\b))\b/i,
  // Not "a managed database".
  /\bmanag(?:e|es|ed|ing)\b(?![\s-]+(?:services?|databases?|instances?)\b)/i,
  /\b(?:oversaw|oversee(?:s|n|ing)?|supervis(?:e|es|ed|ing)(?![\s-]+(?:machine\s+)?learning\b)|headed|mentor(?:ed|ing))\b/i,
];

/** The word of each family the text claims and the sources never do. */
function addedClaims(text: string, sources: string): string[] {
  const read = (value: string) => value.replace(/\bLEDs?\b/g, ' ');
  const known = read(sources);
  return ADDED_ONLY.flatMap((family) => {
    const [word] = family.exec(read(text)) ?? [];
    return word !== undefined && !family.test(known) ? [word] : [];
  });
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

const MASKS: string[] = Object.values(CONTACT_PLACEHOLDERS);
const MASK_RE = /\[(?:LINK|EMAIL|PHONE|NAME)\]/g;
/** Units of a placeholder that are not names. */
const UNIT_WORDS = /\b(?:QPS|RPS|TPS|FPS|KB|MB|GB|TB)\b/g;

const countOf = (text: string, part: string) => text.split(part).length - 1;

/**
 * The other direction: numbers of the original bullet that the rewrite no
 * longer states. A known number must not turn back into a question.
 */
export function droppedNumbers(original: string, suggestion: string): string[] {
  const read = (text: string) =>
    tokenize(
      findPlaceholders(normalize(text)).reduce(
        (out, slot) => out.split(slot).join(' _ '),
        normalize(text),
      ),
    );
  const held = new Set(claimsIn(read(suggestion), true).map((c) => c.key));
  return claimsIn(read(original), false)
    .filter((claim) => !held.has(claim.key))
    .map((claim) => claim.shown);
}

export function checkSuggestion(input: FactCheckInput): {
  ok: boolean;
  rejected: string[];
} {
  const suggestion = normalize(input.suggestion);
  const original = normalize(input.original);
  const rejected = new Set<string>();

  // Placeholders and their questions.
  const slots = findPlaceholders(suggestion);
  const asked = new Set(input.questions.map((q) => normalize(q.placeholder)));
  for (const slot of slots) {
    if (!asked.has(slot) && !original.includes(slot)) {
      rejected.add(`${slot} has no question`);
    }
  }
  for (const slot of asked) {
    if (!slots.includes(slot)) rejected.add(`${slot} is not in the text`);
  }
  for (const [slot] of suggestion.matchAll(/\[[^[\]]*\]/g)) {
    if (!slots.includes(slot) && !MASKS.includes(slot)) {
      if (!original.includes(slot)) rejected.add(slot);
    }
  }
  for (const bracket of ['[', ']']) {
    const stray = (text: string) =>
      countOf(text.replace(/\[[^[\]]*\]/g, ''), bracket);
    if (stray(suggestion) > stray(original)) rejected.add(bracket);
  }
  for (const mask of MASKS) {
    if (countOf(suggestion, mask) !== countOf(original, mask)) {
      rejected.add(mask);
    }
  }

  // One answer fills every copy of a placeholder, inventing the other value.
  for (const slot of slots) {
    if (countOf(suggestion, slot) > Math.max(1, countOf(original, slot))) {
      rejected.add(
        `${slot} more than once (one answer would fill both: give each missing number its own differently worded placeholder, or ask for only one)`,
      );
    }
  }

  // A placeholder's unit is checked like any other text; its X and a leading
  // "%" or "+" are part of the slot.
  let text = suggestion;
  for (const slot of slots) {
    const unit = slot
      .slice(2, -1)
      .replace(/^\s*[%+]/, '')
      .replace(UNIT_WORDS, ' ');
    text = text.split(slot).join(` _ ${unit.toLowerCase()} _ `);
  }
  text = text.replace(MASK_RE, ' _ ');

  const sourceText = (lines: string[]) =>
    lines
      .concat(input.original)
      .map((fact) =>
        findPlaceholders(normalize(fact))
          .reduce((out, slot) => out.split(slot).join(' _ '), normalize(fact))
          .replace(MASK_RE, ' _ '),
      )
      .join('\n');
  const factText = sourceText(input.facts);
  const factTokens = tokenize(factText);
  const tokens = tokenize(text);

  // Numbers, percentages, magnitudes, and what each bare count counts.
  const numberClaims = claimsIn(
    input.numberFacts ? tokenize(sourceText(input.numberFacts)) : factTokens,
    true,
  );
  const held = new Set(numberClaims.map((c) => c.key));
  const pairs = new Set(numberClaims.map((c) => c.pair));
  for (const claim of claimsIn(tokens, false)) {
    if (!held.has(claim.key)) rejected.add(claim.shown);
    else if (claim.pair && !pairs.has(claim.pair)) {
      rejected.add(`${claim.shown} ${claim.counted}`);
    }
  }

  // A scale or leadership claim may not move over from a sibling bullet or
  // the heading either: it needs the same sources a number does.
  const claimSources = input.numberFacts
    ? sourceText(input.numberFacts)
    : factText;
  for (const word of addedClaims(text, claimSources)) rejected.add(word);

  // Technologies in the curated vocabulary.
  const allowed = findSkillLabels([factText]);
  for (const label of skillsIn(text)) {
    if (!allowed.has(label)) rejected.add(label);
  }

  // Anything else shaped like a name.
  const known = new Set(factTokens.map((t) => t.lower.replace(/['’]s$/, '')));
  tokens.forEach((token, i) => {
    if (!looksLikeName(token) || inFacts(token.text, known)) return;
    if (!isAllowedSpelling(tokens, i, allowed)) rejected.add(token.text);
  });

  return { ok: rejected.size === 0, rejected: [...rejected] };
}
