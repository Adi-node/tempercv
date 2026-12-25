import {
  type BulletSuggestionOutput,
  BulletSuggestionOutputSchema,
  type EvidenceItem,
  type GithubRepoData,
  GithubRepoDataSchema,
  maskContactDetails,
  maskSections,
  type ParsedResume,
  type ProfileItem,
  type ProfileSection,
  roastSections,
} from '@tempercv/shared';
import type { LlmClient } from '../llm/client';
import { loadPrompt } from '../llm/prompts';
import { skeleton } from '../profile/build';
import { wrapResumeAsData } from '../profile/extract';
import { checkSuggestion, droppedNumbers } from './fact-check';
import {
  findBannedWords,
  isTrivialRewrite,
  repeatedStart,
} from './style-guard';

/**
 * P3.3 — one bullet, rewritten from real facts only.
 *
 * Blueprint (Feature 2): "The AI rewrites only with facts from the profile
 * and the evidence layer." / "Every suggestion lists the facts it used. Code
 * scans the text for numbers, percentages and technology names. Anything not
 * in the allowed facts means the suggestion is rejected and regenerated." /
 * "'Try another' asks for a different angle."
 *
 * The allowed facts are exactly what the call is given: the bullet's own
 * entry and the GitHub repos that entry names. A subset of profile +
 * evidence, so another project's numbers can never move onto this one.
 * Numbers are narrower still: only the bullet's own and the repos', so a
 * sibling bullet's count can never move either.
 *
 * P3.6 — "Style guard: a banned buzzword list, plain verbs, varied verb
 * starts and the user's own wording kept where it is already fine." A
 * banned word the rewrite brings in is never shown. A banned word the
 * student wrote, or a repeated opening verb, is asked to change; if the
 * model will not, the last truthful rewrite is shown rather than refused.
 */

const UNCHANGED_REASON = 'Your wording already works.';

/** Generations per suggestion before giving up honestly. */
export const MAX_ATTEMPTS = 3;
const FIRST_TEMPERATURE = 0.2;
const ANOTHER_ANGLE_TEMPERATURE = 0.7;
const MAX_REPOS = 2;

export class UnverifiedSuggestionError extends Error {
  constructor() {
    super('every attempt added something the facts do not show');
    this.name = 'UnverifiedSuggestionError';
  }
}

export class ContactInBulletError extends Error {
  constructor() {
    super('the bullet holds contact details');
    this.name = 'ContactInBulletError';
  }
}

export interface EngineDeps {
  llm: LlmClient;
  log?: (line: string) => void;
}

export interface BulletInput {
  section: ProfileSection;
  item: ProfileItem;
  /** The stored bullet, bold markers and all. */
  bullet: string;
  /** From contact, only to mask it. */
  name: string | null;
  evidence: EvidenceItem[];
  parse: ParsedResume | null;
  /** Rewrites the user already saw ("Try another"). */
  previous: string[];
  /** "Fix a finding": the finding's fix direction. Never a fact. */
  fix?: string | null;
}

export const plainLine = (text: string): string =>
  text
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\s*[-•▪●]\s*/, '')
    .trim();

/** The repos this entry names, by repo name or by its own link line. */
function reposFor(input: BulletInput): GithubRepoData[] {
  const { item, evidence, parse } = input;
  const texts = [item.heading, item.subheading, ...item.bullets]
    .filter((t) => t !== null)
    .map(skeleton);
  const heading = skeleton(item.heading ?? '');
  const linked = (repo: GithubRepoData): boolean =>
    heading !== '' &&
    (parse?.links ?? []).some(
      (link) =>
        skeleton(link.url).endsWith(skeleton(`${repo.owner}/${repo.name}`)) &&
        skeleton(link.text ?? '').includes(heading),
    );

  return evidence
    .flatMap((row) => {
      if (row.source !== 'github' || row.kind !== 'repo') return [];
      const parsed = GithubRepoDataSchema.safeParse(row.data);
      return parsed.success ? [parsed.data] : [];
    })
    .filter((repo) => {
      // The profile repo is named after the user: never send it.
      if (repo.name.toLowerCase() === repo.owner.toLowerCase()) return false;
      const name = skeleton(repo.name);
      const named = name.length >= 4 && texts.some((t) => t.includes(name));
      return named || linked(repo);
    })
    .slice(0, MAX_REPOS);
}

/** Repo facts as lines. Never the owner: the username is a contact detail. */
function repoLines(repo: GithubRepoData, name: string | null): string[] {
  const safe = (text: string): string =>
    maskContactDetails(
      text.replace(
        new RegExp(repo.owner.replace(/[^A-Za-z0-9-]/g, ''), 'gi'),
        ' ',
      ),
      name,
    ).text;
  const languages = repo.languages.map((l) => l.name).join(', ');
  return [
    `Repository: ${safe(repo.name)}`,
    repo.description === null ? null : `Description: ${safe(repo.description)}`,
    languages === '' ? null : `Languages: ${languages}`,
    repo.stars > 0 ? `${repo.stars} stars` : null,
    repo.commitCount === null ? null : `${repo.commitCount} commits`,
  ].filter((line) => line !== null);
}

/** The masked bullet and the only facts a rewrite of it may use. */
export function bulletContext(input: BulletInput): {
  original: string;
  facts: string[];
  /** The repo lines: with the original, the only sources of numbers. */
  numberFacts: string[];
  /** The entry's bullets, for "varied verb starts". */
  siblings: string[];
} {
  const only = (bullets: string[]): ProfileSection[] => [
    { ...input.section, items: [{ ...input.item, bullets }] },
  ];
  // The same two passes the roast makes: markers off, then contact masked.
  const clean = (bullets: string[]) => roastSections(only(bullets));
  const masked = (bullets: string[]) =>
    maskSections(clean(bullets), input.name)[0];

  const [plain] = clean([input.bullet])[0].items[0].bullets;
  const [original] = masked([input.bullet]).items[0].bullets;
  if (original === undefined || original !== plain) {
    throw new ContactInBulletError();
  }

  const entry = masked(input.item.bullets);
  const item = entry.items[0];
  const numberFacts = reposFor(input).flatMap((repo) =>
    repoLines(repo, input.name),
  );
  const facts = [
    entry.title,
    item.heading,
    item.subheading,
    // Not the dates: a year must not come back as a count.
    ...item.bullets,
    ...numberFacts,
  ].filter((line) => line !== null);
  return { original, facts, numberFacts, siblings: item.bullets };
}

export async function suggestBullet(
  deps: EngineDeps,
  input: BulletInput,
): Promise<BulletSuggestionOutput> {
  const { original, facts, numberFacts, siblings } = bulletContext(input);
  const previous = input.previous.map(plainLine);
  // Written by a model that read the resume, so masked like any other text.
  const fix = input.fix
    ? maskContactDetails(plainLine(input.fix), input.name).text
    : null;
  let rejected: string[] = [];
  let dropped: string[] = [];
  let repeated: string | null = null;
  // Truthful, but not yet in style.
  let fallback: BulletSuggestionOutput | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const out = await deps.llm.generate({
      kind: 'improve.bullet',
      schema: BulletSuggestionOutputSchema,
      system: loadPrompt('improve/bullet'),
      user: wrapResumeAsData(
        [
          'BULLET TO REWRITE:',
          original,
          '',
          'ITS ENTRY AND REPOSITORY FACTS:',
          ...facts,
          ...(fix ? ['', 'FIX REQUESTED:', fix] : []),
          ...(previous.length ? ['', 'AVOID REPEATING:', ...previous] : []),
          ...(rejected.length ? ['', 'NOT ALLOWED:', ...rejected] : []),
          ...(dropped.length ? ['', 'MUST KEEP:', ...dropped] : []),
          ...(repeated ? ['', 'VARY THE START:', repeated] : []),
        ].join('\n'),
      ),
      temperature:
        previous.length || rejected.length || dropped.length || repeated
          ? ANOTHER_ANGLE_TEMPERATURE
          : FIRST_TEMPERATURE,
    });

    let suggestedText = plainLine(out.suggestedText);
    let { reason, questions } = out;
    // Only an article or a full stop moved: the student's wording stays.
    if (
      suggestedText !== plainLine(original) &&
      isTrivialRewrite(original, suggestedText)
    ) {
      suggestedText = plainLine(original);
      reason = UNCHANGED_REASON;
      questions = [];
    }
    const check = checkSuggestion({
      suggestion: suggestedText,
      facts,
      numberFacts,
      original,
      questions,
    });
    const lost = droppedNumbers(original, suggestedText);
    const banned = findBannedWords(suggestedText);
    const own = new Set(findBannedWords(original));
    const added = banned.filter((word) => !own.has(word));
    repeated = repeatedStart({
      original,
      suggestion: suggestedText,
      siblings,
    });
    if (check.ok && lost.length === 0 && suggestedText !== '') {
      const haystack = facts.map(skeleton);
      const result = {
        suggestedText,
        reason,
        // A "fact used" that is not in the facts is not shown as one.
        factsUsed: out.factsUsed.filter((fact) => {
          const needle = skeleton(fact);
          return needle !== '' && haystack.some((h) => h.includes(needle));
        }),
        questions,
      };
      if (added.length === 0) {
        if (banned.length === 0 && repeated === null) return result;
        fallback = result;
      }
    }
    rejected = [...check.rejected, ...banned];
    dropped = lost;
    // Counts only: the terms come from resume text.
    deps.log?.(
      `improve: attempt ${attempt} rejected (${check.rejected.length} unsupported, ${dropped.length} dropped, ${banned.length + (repeated ? 1 : 0)} style)`,
    );
  }
  if (fallback) return fallback;
  throw new UnverifiedSuggestionError();
}
