/**
 * P3.9 — the pure half of the Improver gate eval: where a finding sits, which
 * editor action answers it, the edits a student could make by hand without
 * adding a fact, and how outcomes add up to PASS or FAIL.
 *
 * Blueprint: "The AI rewrites only with facts from the profile and the
 * evidence layer." "When a number is missing, the suggestion carries a
 * question and a placeholder." Nothing here writes a fact: hand edits only
 * remove, correct or reorder, and a value only the student knows is an
 * obviously synthetic stand-in that lives in memory.
 */
import {
  bulletForFinding,
  type GithubRepoData,
  isSummaryTitle,
  type ProfileSection,
  type ProfileSectionKind,
  type ReportFinding,
  roastSections,
} from '@tempercv/shared';
import {
  BULLET_MAX_CHARS,
  BULLET_MIN_WORDS,
  matchBuzzwords,
  TYPO_CORRECTIONS,
} from '../../roast/checks/text';
import { claimsMissingLink } from '../../roast/links';

export const STAND_IN_DATES = 'Jan 2025 - May 2025';
export const STAND_IN_TEXT = 'Sample detail typed by the student';
export const STAND_IN_TITLE = 'Additional';
export const STAND_IN_LINK = 'https://example.com/synthetic-project-link';

export type Field = 'heading' | 'subheading' | 'dates';

export type Target =
  | { kind: 'bullet'; section: number; item: number; bullet: number }
  | { kind: Field; section: number; item: number }
  | { kind: 'title'; section: number };

const squash = (text: string): string =>
  text
    .replace(/\*\*(?=\S)(.*?\S)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Where the quote sits in the sections as they are now. A bullet wins, by the
 * editor's own rule (`bulletForFinding`); then entry fields, then titles.
 */
export function locateFinding(
  sections: ProfileSection[],
  finding: Pick<ReportFinding, 'quote' | 'itemRef'>,
): Target | null {
  const quote = squash(finding.quote);
  if (quote === '') return null;
  const at = bulletForFinding(sections, finding);
  if (at) {
    for (const [s, section] of sections.entries()) {
      if (section.hidden === true) continue;
      for (const [i, item] of section.items.entries()) {
        if (item.id !== at.itemId) continue;
        const b = item.bullets.indexOf(at.bullet);
        if (b >= 0) return { kind: 'bullet', section: s, item: i, bullet: b };
      }
    }
  }
  for (const [s, section] of sections.entries()) {
    if (section.hidden === true) continue;
    for (const [i, item] of section.items.entries()) {
      if (finding.itemRef !== null && item.id !== finding.itemRef) continue;
      for (const kind of ['heading', 'subheading', 'dates'] as const) {
        if (squash(item[kind] ?? '').includes(quote)) {
          return { kind, section: s, item: i };
        }
      }
    }
  }
  const title = sections.findIndex(
    (s) => s.hidden !== true && squash(s.title).includes(quote),
  );
  return title < 0 ? null : { kind: 'title', section: title };
}

export type Route =
  /** The finding's line is (or was) a bullet: the "fix a finding" workflow. */
  | { kind: 'bullet' }
  /** An entry field or section title, edited or deleted by hand. */
  | { kind: 'field' }
  | { kind: 'dates' }
  | { kind: 'page_count' }
  | { kind: 'missing_section' }
  | { kind: 'parse_health' }
  | { kind: 'no_readme' }
  /** "No project link": add one to the entry. */
  | { kind: 'missing_link' }
  /** A strong repo left off: add it as an entry. */
  | { kind: 'strong_repo' }
  | { kind: 'no_fix_path' };

/** `target` is where the quote sat before any fix. */
export function routeFinding(
  finding: Pick<ReportFinding, 'check' | 'category' | 'neutralReason'>,
  target: Target | null,
): Route {
  switch (finding.check) {
    case 'structure.page_count':
      return { kind: 'page_count' };
    case 'structure.missing_sections':
      return { kind: 'missing_section' };
    case 'structure.parse_health':
      return { kind: 'parse_health' };
    case 'evidence.repo_no_readme':
      return { kind: 'no_readme' };
    case 'evidence.strong_repos_missing':
      return { kind: 'strong_repo' };
    case 'text.date_consistency':
      // The quote of a missing-date finding is the heading or a bullet, but
      // the answer is always the dates field.
      return target ? { kind: 'dates' } : { kind: 'no_fix_path' };
    default:
      if (!target) return { kind: 'no_fix_path' };
      if (
        finding.check.startsWith('analysis.') &&
        finding.category === 'missing_information' &&
        target.kind !== 'title' &&
        claimsMissingLink(finding.neutralReason)
      ) {
        return { kind: 'missing_link' };
      }
      return { kind: target.kind === 'bullet' ? 'bullet' : 'field' };
  }
}

/** The core kind a missing-section finding names. */
export function missingKind(fixDirection: string): ProfileSectionKind | null {
  const label = /\b(Education|Skills|Projects|Experience)\b/.exec(
    fixDirection,
  )?.[1];
  return label ? (label.toLowerCase() as ProfileSectionKind) : null;
}

const KIND_WORDS: Partial<Record<ProfileSectionKind, RegExp>> = {
  education: /educat|academic|qualification|school/i,
  skills: /skill|tech|tool|competenc/i,
  projects: /project|built|portfolio/i,
  experience: /experien|work|intern|employ/i,
};

/**
 * The section a student would re-type as `kind`: never a core one (that
 * would only move the gap) and never the summary. -1 when there is none.
 */
export function retypeCandidate(
  sections: ProfileSection[],
  kind: ProfileSectionKind,
): number {
  const open = sections
    .map((section, index) => ({ section, index }))
    .filter(
      ({ section }) =>
        section.hidden !== true &&
        ['awards', 'certifications', 'other'].includes(section.kind) &&
        !isSummaryTitle(section.title),
    );
  const named = open.find(({ section }) =>
    KIND_WORDS[kind]?.test(section.title),
  );
  return (named ?? open[0])?.index ?? -1;
}

/**
 * The repo a "strong repo left off" reason is about. The reason names it
 * (never its owner) and states its own numbers.
 */
export function repoFor(
  reason: string,
  repos: GithubRepoData[],
): GithubRepoData | null {
  const counted = repos.filter((repo) => {
    const commits =
      repo.commitCount === null ? '' : ` and ${repo.commitCount} commits`;
    return reason.includes(` has ${repo.stars} stars${commits} but`);
  });
  const named = counted
    .filter(
      (repo) =>
        reason.includes(repo.name) ||
        reason.includes(repo.name.replace(/\./g, ' ')),
    )
    .sort((a, b) => b.name.length - a.name.length);
  return named[0] ?? counted[0] ?? null;
}

/** "May 2025 - Jan 2025" the right way round; null when not two ends. */
export function swapRange(dates: string): string | null {
  const parts = dates.split(/\s*[-–—]\s*|\s+to\s+/i);
  return parts.length === 2 ? `${parts[1]} - ${parts[0]}` : null;
}

export function fixTypos(line: string): string {
  let out = line.replace(/\b([A-Za-z]+)(\s+\1\b)+/gi, '$1');
  out = out.replace(/(?<![\w.[])i(?![\w.\]])/g, 'I');
  for (const [typo, correction] of Object.entries(TYPO_CORRECTIONS)) {
    out = out.replace(new RegExp(`\\b${typo}\\b`, 'gi'), (found) =>
      found[0] === found[0]?.toUpperCase()
        ? correction[0].toUpperCase() + correction.slice(1)
        : correction,
    );
  }
  return out;
}

const tidy = (line: string): string =>
  line
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/([,;])(?:\s*[,;])+/g, '$1')
    .replace(/:\s*[,;]/g, ':')
    .replace(/^[\s,;:&-]+|[\s,;:&-]+$/g, '')
    .replace(/\b(?:and|with|a|an)$/i, '')
    .trim();

const escapeRegex = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Take whole listed words or skills out of a line. */
export function removeTerms(line: string, terms: string[]): string {
  let out = line;
  for (const term of terms) {
    out = out.replace(
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegex(term)}(?![\\p{L}\\p{N}+#])`,
        'giu',
      ),
      '',
    );
  }
  return tidy(out.replace(/\(\s*\)/g, ''));
}

/** Cut an over-long line down, comfortably under the length check. */
export function cutDown(line: string): string {
  const words = line.trim().split(/\s+/).slice(0, 25);
  while (words.join(' ').length > BULLET_MAX_CHARS && words.length > 1) {
    words.pop();
  }
  return tidy(words.join(' '));
}

export type HandEdit =
  { action: 'edit_text'; text: string } | { action: 'delete' };

/**
 * What the student could do to this line by hand without adding a fact, or
 * null when only they can word the answer. `unproven` is the evidence check's
 * list for this line.
 */
export function handEdit(
  finding: Pick<ReportFinding, 'check' | 'category'>,
  line: string,
  unproven: string[],
): HandEdit | null {
  const edited = (text: string): HandEdit | null => {
    if (text === line) return null;
    return text === '' ? { action: 'delete' } : { action: 'edit_text', text };
  };
  switch (finding.check) {
    case 'text.typos':
      return edited(fixTypos(line));
    case 'text.buzzwords':
      return edited(removeTerms(line, matchBuzzwords(line)));
    case 'text.bullet_length':
      return line.trim().split(/\s+/).length <= BULLET_MIN_WORDS
        ? { action: 'delete' }
        : edited(cutDown(line));
    case 'evidence.unproven_skills':
      return edited(removeTerms(line, unproven));
    default:
      if (finding.category === 'unnecessary_content') {
        return { action: 'delete' };
      }
      return finding.category === 'errors' ? edited(fixTypos(line)) : null;
  }
}

/**
 * Do the re-run code checks still report this check on the changed lines?
 * `lines` are the changed field's new texts (none when it was deleted).
 */
export function stillFlagged(
  rechecked: ReadonlyArray<{
    check: string;
    quote: string | null;
    itemRef: string | null;
  }>,
  finding: Pick<ReportFinding, 'check' | 'itemRef'>,
  lines: string[],
): boolean {
  const wanted = roastLines(lines);
  return rechecked.some(
    (f) =>
      f.check === finding.check &&
      f.itemRef === finding.itemRef &&
      wanted.includes(squash(f.quote ?? '')),
  );
}

const roastLines = (lines: string[]): string[] => lines.map(squash);

/** The sections the code checks and the roast would read after the edits. */
export const visibleSections = roastSections;

export const OUTCOMES = [
  /** The AI rewrite, or the direct editor action, resolved it. */
  'fixed',
  /** An earlier fix already removed or changed the line. */
  'fixed_by_earlier',
  /** A hand edit that adds no fact (or a synthetic stand-in) resolved it. */
  'fixed_by_hand',
  /** Fixed on GitHub, not on the resume. Not verifiable here. */
  'outside_app',
  'no_change',
  'refused',
  'still_flagged',
  'no_fix_path',
  'error',
  'not_run',
] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** What the "fix a finding" call answered, when one was made. */
export type AiResult = 'rewrite' | 'no_change' | 'refused' | 'error';

const WORKING: ReadonlySet<Outcome> = new Set([
  'fixed',
  'fixed_by_earlier',
  'fixed_by_hand',
  'outside_app',
]);

export const hasFixPath = (outcome: Outcome): boolean => WORKING.has(outcome);

export function tally(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts.size === 0
    ? 'none'
    : [...counts]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, n]) => `${key}=${n}`)
        .join(' ');
}

export interface GateInput {
  resumes: number;
  failed: number;
  outcomes: Outcome[];
  privacyHits: number;
  invented: number;
  /** Every parse-back status, before and after. */
  parseBacks: string[];
}

export function gatePasses(input: GateInput): boolean {
  return (
    input.resumes > 0 &&
    input.failed === 0 &&
    input.privacyHits === 0 &&
    input.invented === 0 &&
    input.outcomes.every(hasFixPath) &&
    input.parseBacks.every((status) => status === 'passed')
  );
}
