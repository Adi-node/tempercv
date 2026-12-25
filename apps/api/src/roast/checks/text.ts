import type {
  ProfileItem,
  ResumeProfile,
  RoastFinding,
} from '@tempercv/shared';
import type { RuleCheckInput } from './types';

/**
 * P2.1 (line-level third) — the text rule checks, pure functions: date
 * consistency, bullet length, buzzwords, typos. No I/O, no LLM, no DB —
 * `checkText` reads the stored profile and returns findings; `parse`
 * is deliberately untouched (the text checks own no whole-document
 * fact). The structural checks (page count, missing sections, parse
 * health) and the evidence checks are sibling modules, not this one.
 *
 * Blueprint quotes baked into this module:
 * - "Rule checks in code: page count, missing sections, dates, bullet
 *   length, buzzwords, typos, parse health."
 * - Finding categories: "content (vague bullets, no impact, buzzwords,
 *   passive voice), missing information (project links, roles, dates),
 *   unnecessary content ..., formatting and parse safety, and errors
 *   (typos, inconsistent dates and tenses)."
 * - "Report nothing when nothing is wrong." — a clean input returns
 *   [], and UNPARSEABLE dates never report: code cannot distinguish an
 *   extraction artifact from a resume defect, so it stays silent
 *   rather than risk a false accusation. The typo heuristics stay
 *   high-confidence for the same reason.
 * - "The same resume gives the same roast." — fully deterministic: no
 *   Date.now, no randomness, no environment reads, no comparisons to
 *   "today"; sections, items, bullets and list entries are read in
 *   stored order.
 *
 * House rules (roast/checks/types.ts):
 * - PRIVACY: `profile.contact` is never read — contact details never
 *   enter a finding; quotes come from section text only.
 * - SEVERITY: 'major' and 'minor' only; 'critical' is reserved for
 *   LLM-judged findings (P2.3).
 * - QUOTES: every quote is an exact substring of a stored field (a
 *   section title, a heading, a subheading, a bullet, or the dates
 *   string itself) — never synthesized; itemRef is the item's id, or
 *   null only when the finding belongs to a section title.
 * - Passive voice ("responsible for") is deliberately NOT a buzzword:
 *   judging vague phrasing is the LLM rubric's job (P2.3), not a word
 *   list.
 * - The stored wording is NEUTRAL (one plain sentence per field); the
 *   tone layer (P2.6) rewrites it later and never re-runs analysis.
 */

// ---------------------------------------------------------------------------
// Date parsing — conservative on purpose
// ---------------------------------------------------------------------------

/**
 * One end of a date range (or a single date): a month and year ("Jun
 * 2023", "06/2023") or a bare year ("2023"). The precision decides
 * what the end can be compared against.
 */
type DateValue =
  | { precision: 'year'; year: number }
  | { precision: 'month'; year: number; month: number };

/**
 * What one stored `dates` string parsed as. A range's `start`/`end` are
 * null when that end is open ("Present"/"Current") — an open end is
 * never comparable and never inverted. The whole result is null when
 * the string does not clearly read as a date or a two-ended range.
 */
type ParsedDates =
  | { kind: 'single'; value: DateValue }
  | {
      kind: 'range';
      startRaw: string;
      endRaw: string;
      start: DateValue | null;
      end: DateValue | null;
    }
  | null;

/** Month names as resumes write them, full and abbreviated. */
const MONTHS_BY_NAME: Readonly<Record<string, number>> = {
  apr: 4,
  april: 4,
  aug: 8,
  august: 8,
  dec: 12,
  december: 12,
  feb: 2,
  february: 2,
  jan: 1,
  january: 1,
  jul: 7,
  july: 7,
  jun: 6,
  june: 6,
  mar: 3,
  march: 3,
  may: 5,
  nov: 11,
  november: 11,
  oct: 10,
  october: 10,
  sep: 9,
  sept: 9,
  september: 9,
};

/** Open range ends — case-insensitive, never comparable. */
const OPEN_END_PATTERN = /^(present|current)$/i;

/** Range separators: hyphen / en dash / em dash, spaces optional. */
const RANGE_DASH_PATTERN = /\s*[-–—]\s*/;

/** The word "to" as a separator, spaces required ("Jun 2024 to Jun 2023"). */
const RANGE_TO_PATTERN = /\s+to\s+/i;

/**
 * Parse ONE date endpoint, conservatively. Accepted forms: "2023",
 * "Jun 2023", "June 2023", "Jun. 2023", "06/2023". Anything else —
 * day-first dates, bare months, stray words — is unparseable, and an
 * unparseable end makes the whole `dates` string unparseable: code
 * cannot tell an extraction artifact from a resume defect, so it says
 * nothing rather than risk a false accusation.
 */
function parseDatePoint(raw: string): DateValue | null {
  const token = raw.trim();
  if (token === '') {
    return null;
  }
  const bareYear = /^(\d{4})$/.exec(token);
  if (bareYear !== null) {
    return { precision: 'year', year: Number(bareYear[1]) };
  }
  const monthSlashYear = /^(\d{1,2})\/(\d{4})$/.exec(token);
  if (monthSlashYear !== null) {
    const month = Number(monthSlashYear[1]);
    return month >= 1 && month <= 12
      ? { precision: 'month', year: Number(monthSlashYear[2]), month }
      : null;
  }
  const monthNameYear = /^([A-Za-z]+)\.?\s+(\d{4})$/.exec(token);
  if (monthNameYear !== null) {
    const month = MONTHS_BY_NAME[monthNameYear[1].toLowerCase()];
    if (month !== undefined) {
      return {
        precision: 'month',
        year: Number(monthNameYear[2]),
        month,
      };
    }
  }
  return null;
}

/** One range end: a parsed date, an open end, or unparseable (null). */
function parseRangeEnd(raw: string): DateValue | 'open' | null {
  const token = raw.trim();
  return OPEN_END_PATTERN.test(token) ? 'open' : parseDatePoint(token);
}

/** Two ends into one range; either end unparseable kills the whole string. */
function rangeFrom(startRaw: string, endRaw: string): ParsedDates {
  const start = parseRangeEnd(startRaw);
  const end = parseRangeEnd(endRaw);
  if (start === null || end === null) {
    return null;
  }
  return {
    kind: 'range',
    startRaw: startRaw.trim(),
    endRaw: endRaw.trim(),
    start: start === 'open' ? null : start,
    end: end === 'open' ? null : end,
  };
}

/**
 * Parse a full stored `dates` string: a two-ended range (dash or "to"
 * separator; three or more dash parts, as in "2023-06-15", never
 * parse) or a single date point. Keeps each end's raw text so a finding
 * can name the two ends exactly as the resume printed them.
 */
function parseDates(raw: string): ParsedDates {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const dashParts = trimmed.split(RANGE_DASH_PATTERN);
  if (dashParts.length === 2) {
    return rangeFrom(dashParts[0], dashParts[1]);
  }
  if (dashParts.length > 2) {
    return null;
  }
  const toParts = trimmed.split(RANGE_TO_PATTERN);
  if (toParts.length === 2) {
    return rangeFrom(toParts[0], toParts[1]);
  }
  if (toParts.length > 2) {
    return null;
  }
  const value = parseDatePoint(trimmed);
  return value === null ? null : { kind: 'single', value };
}

/**
 * Is the end provably before the start? Fires only when EVERY reading
 * of the two ends agrees. Two month-precision ends compare their
 * (year, month) pairs directly; when either end is a bare year
 * ("2024-2023" style) the years alone decide — a bare year spans all
 * twelve of its months, so equal years are never inverted ("Jun 2023
 * - 2023" stays silent).
 */
function endIsBeforeStart(start: DateValue, end: DateValue): boolean {
  if (start.precision === 'month' && end.precision === 'month') {
    return (
      end.year < start.year ||
      (end.year === start.year && end.month < start.month)
    );
  }
  return end.year < start.year;
}

// ---------------------------------------------------------------------------
// Shared line helpers
// ---------------------------------------------------------------------------

/** A stored field only counts as quotable when it has visible text. */
function isQuotable(text: string | null): text is string {
  return text !== null && text.trim() !== '';
}

/** Whitespace-separated word count of a stored line. */
function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
}

/** Escape regex metacharacters so list entries match literally. */
function escapeForRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every quotable line in the profile, in stored order: section titles
 * (itemRef null), then each item's heading, subheading and bullets.
 * Blank fields are skipped — a finding must quote real stored text.
 */
function forEachScannableLine(
  profile: ResumeProfile,
  visit: (line: string, itemRef: string | null) => void,
): void {
  for (const section of profile.sections) {
    if (isQuotable(section.title)) {
      visit(section.title, null);
    }
    for (const item of section.items) {
      if (isQuotable(item.heading)) {
        visit(item.heading, item.id);
      }
      if (isQuotable(item.subheading)) {
        visit(item.subheading, item.id);
      }
      for (const bullet of item.bullets) {
        if (isQuotable(bullet)) {
          visit(bullet, item.id);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// text.date_consistency
// ---------------------------------------------------------------------------

/**
 * The line a missing-dates finding pins itself to: the item's heading,
 * else its first bullet with visible text ("the stored text always
 * exists somewhere"). null when the item holds no quotable line at all
 * — an upstream-dropped shape, so the caller stays silent rather than
 * emit a finding with nothing to highlight.
 */
function quotableText(item: ProfileItem): string | null {
  if (isQuotable(item.heading)) {
    return item.heading;
  }
  return item.bullets.find(isQuotable) ?? null;
}

/** A year, or "Jun'24", printed in a heading the extractor did not split. */
const DATE_IN_TEXT =
  /\b(?:19|20)\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s*['’]\d{2}\b/i;

/**
 * text.date_consistency — experience and education items only, in
 * stored order. Missing dates (dates null): major in experience, minor
 * in education. An inverted range is an error, major. Projects, skills,
 * awards, certifications and other sections are never date-checked —
 * optional dates there are not a defect. Unparseable dates — anything
 * that does not clearly read as a supported form, including a
 * blank-but-present string — NEVER report.
 */
function dateConsistencyFindings(profile: ResumeProfile): RoastFinding[] {
  const findings: RoastFinding[] = [];
  for (const section of profile.sections) {
    if (section.kind !== 'experience' && section.kind !== 'education') {
      continue;
    }
    for (const item of section.items) {
      if (item.dates === null) {
        if (
          DATE_IN_TEXT.test(`${item.heading ?? ''}\n${item.subheading ?? ''}`)
        ) {
          continue;
        }
        const quote = quotableText(item);
        if (quote === null) {
          continue;
        }
        const isExperience = section.kind === 'experience';
        findings.push({
          check: 'text.date_consistency',
          category: 'missing_information',
          severity: isExperience ? 'major' : 'minor',
          quote,
          itemRef: item.id,
          neutralReason: isExperience
            ? 'This experience entry has no dates.'
            : 'This education entry has no dates.',
          fixDirection: isExperience
            ? 'Add the start and end dates for this role.'
            : 'Add the start and end dates for this program.',
        });
        continue;
      }
      const parsed = parseDates(item.dates);
      if (
        parsed === null ||
        parsed.kind !== 'range' ||
        parsed.start === null ||
        parsed.end === null
      ) {
        continue;
      }
      if (!endIsBeforeStart(parsed.start, parsed.end)) {
        continue;
      }
      findings.push({
        check: 'text.date_consistency',
        category: 'errors',
        severity: 'major',
        quote: item.dates,
        itemRef: item.id,
        neutralReason: `The end date (${parsed.endRaw}) is before the start date (${parsed.startRaw}).`,
        fixDirection:
          'Put the earlier date first so the range reads from start to end.',
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// text.bullet_length
// ---------------------------------------------------------------------------

/** More words than this makes a bullet over-long. */
export const BULLET_MAX_WORDS = 30;

/** More characters than this makes a bullet over-long. */
export const BULLET_MAX_CHARS = 200;

/** This many words or fewer cannot show impact. */
export const BULLET_MIN_WORDS = 2;

/**
 * text.bullet_length — every stored bullet of every section, in stored
 * order. Over-length and too-short are mutually exclusive by
 * construction (if/else): one finding per bullet at most, over-length
 * first. Blank bullets are skipped — there is no line to quote.
 */
function bulletLengthFindings(profile: ResumeProfile): RoastFinding[] {
  const findings: RoastFinding[] = [];
  for (const section of profile.sections) {
    for (const item of section.items) {
      for (const bullet of item.bullets) {
        if (!isQuotable(bullet)) {
          continue;
        }
        const words = countWords(bullet);
        const chars = bullet.length;
        if (words > BULLET_MAX_WORDS || chars > BULLET_MAX_CHARS) {
          findings.push({
            check: 'text.bullet_length',
            category: 'content',
            severity: 'minor',
            quote: bullet,
            itemRef: item.id,
            neutralReason: `This bullet is ${words} words long (${chars} characters).`,
            fixDirection:
              'Split it into two bullets or cut it down to one sentence.',
          });
        } else if (words <= BULLET_MIN_WORDS) {
          findings.push({
            check: 'text.bullet_length',
            category: 'content',
            severity: 'minor',
            quote: bullet,
            itemRef: item.id,
            neutralReason: `This bullet has only ${words} ${words === 1 ? 'word' : 'words'}.`,
            fixDirection:
              'Expand it to state what you did and what it achieved.',
          });
        }
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// text.buzzwords
// ---------------------------------------------------------------------------

/**
 * The documented buzzword list — unverifiable self-praise phrases the
 * Roast flags wherever they appear (case-insensitive, word-boundary:
 * "passionately" never matches "passionate", "team players" never
 * matches "team player"). Extensions are allowed but conservative, and
 * the test suite covers every entry. Passive-voice patterns such as
 * "responsible for" are deliberately absent: that judgment belongs to
 * the LLM rubric (P2.3), not a word list.
 */
export const BUZZWORDS: readonly string[] = [
  'hardworking',
  'hard-working',
  'hard working',
  'team player',
  'detail-oriented',
  'detail oriented',
  'results-oriented',
  'results oriented',
  'results-driven',
  'self-starter',
  'self-motivated',
  'go-getter',
  'passionate',
  'dynamic',
  'synergy',
  'think outside the box',
  'innovative',
  'ninja',
  'guru',
  'rockstar',
  'rock star',
  'dedicated',
  'strategic thinker',
  'excellent communication skills',
  'fast learner',
  'quick learner',
  'proactive',
  'hardworking professional',
];

/** Following nouns that make a word a technical term, not self-praise. */
const TECHNICAL_USE: Readonly<Record<string, string>> = {
  dynamic:
    '(?![\\s-]+(?:programming|memory|allocation|typing|types?|routing|routes?|content|data|web|websites?|pages?|arrays?|dispatch|loading|scaling|analysis|rendering|linking|library|libraries|forms?|ui|dns|pricing|quer(?:y|ies)|sql)\\b)',
  dedicated:
    '(?![\\s-]+(?:threads?|servers?|workers?|connections?|process(?:es)?|databases?|services?|channels?|queues?|instances?|machines?|pools?|resources?|hardware|gpus?|cores?|ports?|endpoints?|pages?|modules?|tables?|nodes?|microservices?|containers?|rooms?|sockets?|dashboards?|panels?|apis?)\\b)',
};

/** One compiled pattern per buzzword entry, in list order. */
const BUZZWORD_PATTERNS: ReadonlyArray<{ entry: string; pattern: RegExp }> =
  BUZZWORDS.map((entry) => ({
    entry,
    pattern: new RegExp(
      `\\b${escapeForRegex(entry)}\\b${TECHNICAL_USE[entry] ?? ''}`,
      'i',
    ),
  }));

/**
 * The listed buzzwords one line carries, in list order, technical uses
 * excepted. Shared with the improve style guard.
 */
export function matchBuzzwords(line: string): string[] {
  return BUZZWORD_PATTERNS.filter((b) => b.pattern.test(line)).map(
    (b) => b.entry,
  );
}

/**
 * text.buzzwords — one finding per line (section title, heading,
 * subheading or bullet) carrying at least one listed phrase; the reason
 * lists every matched entry in list order. itemRef is null only when
 * the line is a section title.
 */
function buzzwordFindings(profile: ResumeProfile): RoastFinding[] {
  const findings: RoastFinding[] = [];
  forEachScannableLine(profile, (line, itemRef) => {
    const matched = matchBuzzwords(line);
    if (matched.length === 0) {
      return;
    }
    findings.push({
      check: 'text.buzzwords',
      category: 'content',
      severity: 'minor',
      quote: line,
      itemRef,
      neutralReason: `This line uses buzzwords (${matched.join(', ')}) instead of concrete facts.`,
      fixDirection:
        'Replace each buzzword with a specific example of what you did.',
    });
  });
  return findings;
}

// ---------------------------------------------------------------------------
// text.typos
// ---------------------------------------------------------------------------

/**
 * High-frequency resume misspellings, each mapped to its correction for
 * the reason text. Word-boundary, case-insensitive; the test suite
 * covers every entry — a false accusation is worse than silence, so
 * only near-certain misspellings belong here.
 */
export const TYPO_CORRECTIONS: Readonly<Record<string, string>> = {
  acheived: 'achieved',
  acheive: 'achieve',
  responsiblities: 'responsibility',
  responsibilty: 'responsibility',
  managment: 'management',
  enviroment: 'environment',
  developement: 'development',
  experiance: 'experience',
  experince: 'experience',
  knowlege: 'knowledge',
  knoweldge: 'knowledge',
  recieve: 'receive',
  recieved: 'received',
  seperate: 'separate',
  seperated: 'separated',
  occured: 'occurred',
  adress: 'address',
  sucessful: 'successful',
  maintainance: 'maintenance',
  commited: 'committed',
  independant: 'independent',
  certifed: 'certified',
  acheivement: 'achievement',
  enviromnent: 'environment',
};

/** One compiled pattern per dictionary entry, in dictionary order. */
const TYPO_PATTERNS: ReadonlyArray<{
  typo: string;
  correction: string;
  pattern: RegExp;
}> = Object.entries(TYPO_CORRECTIONS).map(([typo, correction]) => ({
  typo,
  correction,
  pattern: new RegExp(`\\b${escapeForRegex(typo)}\\b`, 'i'),
}));

/** The same word twice in a row, case-insensitive ("the the", "and and"). */
const DOUBLED_WORD_PATTERN = /\b([A-Za-z]+)\s+\1\b/gi;

/**
 * A standalone lowercase "i" — case-sensitive, so "I", "iOS" and "AI"
 * never match. matchAll leaves the shared pattern's state untouched.
 */
const STANDALONE_I_PATTERN = /\bi\b/g;

/**
 * Guarded lowercase-pronoun detection. Fires on "i built", "and i", "i."
 * mid-line — but NEVER on "i.e." (with or without internal spaces), nor
 * on a roman-numeral list marker opening the line: "i." / "i)" / "i,".
 */
function hasLowercaseIPronoun(line: string): boolean {
  const firstLetter = /[A-Za-z0-9]/.exec(line);
  const firstLetterAt = firstLetter === null ? -1 : firstLetter.index;
  for (const match of line.matchAll(STANDALONE_I_PATTERN)) {
    // "i.e." — the abbreviation, whatever follows the first dot.
    if (/^i\.\s*e\.?/i.test(line.slice(match.index))) {
      continue;
    }
    // A loop or index variable: "for i in", "a[i]", "i = 0", "i-th", "i, j".
    const head = line.slice(0, match.index);
    const tail = line.slice(match.index + 1);
    if (
      /(?:\bfor\s+(?:\(\s*)?|[[=+*/<>-]\s*)$/i.test(head) ||
      /^(?:\s*[=<>+*/[\]-]|\s+in\s|\s*,\s*j\b|\s+j\b)/.test(tail)
    ) {
      continue;
    }
    // Roman-numeral marker as the line's first word: "i." / "i)" / "i,".
    const after = line[match.index + 1] ?? '';
    if (
      match.index === firstLetterAt &&
      (after === '.' || after === ')' || after === ',')
    ) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Every typo suspect on one line, as reason fragments: doubled words
 * (first-appearance order, deduplicated), the lowercase pronoun "i",
 * then dictionary misspellings (dictionary order).
 */
function typoSuspects(line: string): string[] {
  const fragments: string[] = [];
  const doubledSeen = new Set<string>();
  for (const match of line.match(DOUBLED_WORD_PATTERN) ?? []) {
    const word = match.split(/\s+/)[0].toLowerCase();
    if (!doubledSeen.has(word)) {
      doubledSeen.add(word);
      fragments.push(`the word "${word}" is doubled`);
    }
  }
  if (hasLowercaseIPronoun(line)) {
    fragments.push('the pronoun "i" should be "I"');
  }
  for (const entry of TYPO_PATTERNS) {
    if (entry.pattern.test(line)) {
      fragments.push(`"${entry.typo}" should be "${entry.correction}"`);
    }
  }
  return fragments;
}

/**
 * text.typos — one finding per line (section title, heading, subheading
 * or bullet) listing every suspect found on it; quote = the line,
 * itemRef = the item's id or null for a section-title line.
 */
function typoFindings(profile: ResumeProfile): RoastFinding[] {
  const findings: RoastFinding[] = [];
  forEachScannableLine(profile, (line, itemRef) => {
    const fragments = typoSuspects(line);
    if (fragments.length === 0) {
      return;
    }
    findings.push({
      check: 'text.typos',
      category: 'errors',
      severity: 'minor',
      quote: line,
      itemRef,
      neutralReason: `Possible typos on this line: ${fragments.join('; ')}.`,
      fixDirection: 'Correct the flagged words.',
    });
  });
  return findings;
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/**
 * The text-level rule checks, in order: date consistency, bullet
 * length, buzzwords, typos. Pure and deterministic — "The same resume
 * gives the same roast" — and a clean input returns [].
 */
export function checkText(input: RuleCheckInput): RoastFinding[] {
  return [
    ...dateConsistencyFindings(input.profile),
    ...bulletLengthFindings(input.profile),
    ...buzzwordFindings(input.profile),
    ...typoFindings(input.profile),
  ];
}
