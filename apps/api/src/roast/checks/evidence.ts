/**
 * P2.2 — the evidence checks, pure functions: "skills compared with
 * project stacks and GitHub data". One check per blueprint evidence
 * finding: "Evidence findings add skills with no proof, strong repos
 * left off the resume and project repos with no README."
 *
 * Blueprint quotes baked into this module:
 * - "Evidence checks in code: skills compared with project stacks and
 *   GitHub data."
 * - "Evidence findings add skills with no proof, strong repos left off
 *   the resume and project repos with no README."
 * - "A failed evidence fetch never blocks a feature. The result says
 *   what could not be checked." — the checks run only on evidence that
 *   EXISTS: a repo row with hasReadme null is "could not be checked",
 *   never a finding, and a resume link with no matching repo row is
 *   never a finding either (the evidence view reports fetch failures).
 *   A row whose data no longer parses against its schema is skipped,
 *   never thrown on.
 * - "Annotations matter because a label such as 'GitHub' hides the real
 *   URL." — link annotations count as repo mentions (the strong-repo
 *   presence search) and as repo links (the README check).
 * - "The same resume gives the same roast." — fully deterministic: no
 *   Date.now, no randomness, no environment reads. Sections, items and
 *   bullets iterate in stored order; strong-repo candidates sort stars
 *   desc, then commitCount desc (null counts as unknown, so last), then
 *   name asc, and equal candidates keep stored order (sort is stable
 *   in Node).
 *
 * House rules (roast/checks/types.ts):
 * - PRIVACY: `profile.contact` is never read — quotes come from section
 *   text and parsed link lines only.
 * - SEVERITY: 'major' and 'minor' only; 'critical' is reserved for
 *   LLM-judged findings (P2.3).
 * - QUOTES: always an exact stored item field (heading, subheading,
 *   bullet) or a parsed link's own extracted line text — never
 *   synthesized. An absence (a strong repo missing from the resume) has
 *   no line to highlight, so it quotes null.
 * - HONESTY (golden rule 1: "The AI never invents facts"): reasons
 *   state what was searched and what was found — a skill is never
 *   "missing", only not shown in the resume and the checked repos; a
 *   repo's numbers come from its evidence row and only non-null fields
 *   are stated.
 * - IGNORED BY DESIGN: LeetCode and Codeforces rows entirely
 *   (competitive-programming profiles prove no specific technology
 *   skill), 'fetch_error' rows, and GitHub 'user' rows.
 * - The stored wording is NEUTRAL, one plain sentence per field; the
 *   tone layer (P2.6) rewrites it later and never re-runs analysis.
 */

import {
  type EvidenceItem,
  type GithubRepoData,
  GithubRepoDataSchema,
  maskContactDetails,
  type ParsedResume,
  type ProfileItem,
  type ProfileSection,
  type ProfileSectionKind,
  type ResumeProfile,
  type RoastFinding,
  scanForContactDetails,
} from '@tempercv/shared';
import { skeleton } from '../../profile/build';
import type { EvidenceCheckInput } from './types';

/**
 * Skills-line tokens of this many characters or fewer (C, C++, Go, R —
 * "PHP" is 3, C++ is 3) match by word boundary on the raw text,
 * case-insensitively; longer tokens match by skeleton containment. The
 * split exists because a skeleton substring would let "c" match "css".
 */
export const SHORT_TOKEN_MAX_CHARS = 3;

/** A skills-line token of more than this many words is prose, not a skill. */
export const MAX_SKILL_TOKEN_WORDS = 4;

/** A non-fork, non-archived repo with at least this many stars is strong. */
export const STRONG_REPO_MIN_STARS = 10;

/** A non-fork, non-archived repo with at least this many commits is strong. */
export const STRONG_REPO_MIN_COMMITS = 100;

/** At most this many missing strong repos are reported, strongest first. */
export const MAX_STRONG_REPO_FINDINGS = 3;

/**
 * Skills lines list technologies separated by commas, slashes,
 * semicolons, pipes, parentheses or bullet glyphs — one skills bullet often holds the whole
 * flattened list. Conjunctions join the last few entries ("Python, Java
 * and C++", "C++ & Git"), so each separator piece splits on them too.
 * " and " requires spaces on both sides — the one-word skill "Android"
 * is unaffected; "&" joins with or without spaces.
 */
const SKILL_TOKEN_SEPARATORS = /[,;/|()•‣◦▪●■·]/u;
const SKILL_CONJUNCTIONS = /\s+and\s+|\s*&\s*/i;

/**
 * A category label such as "Languages:" or "Frameworks & Libraries:", at the
 * start of the bullet or after a list separator. Removed before splitting so
 * "&" or spaces inside a label never turn it into a skill.
 */
const CATEGORY_LABEL = /(^|[,;|•‣◦▪●■·])[^:,;|•‣◦▪●■·]{1,40}:/gu;

/** Level notes, durations and category words — never skills on their own. */
const NOT_A_SKILL =
  /^(?:basics?|basic (?:knowledge|understanding)|familiar(?:ity)?|beginner|elementary|novice|intermediate|advanced|proficient|expert|fluent|native|conversant|learning|currently learning|exposure|fundamentals|working knowledge|hands[- ]on|in progress|etc\.?|others?|languages|databases?|frameworks?|libraries|tools|technologies|cloud|web|\d+\+?\s*(?:years?|yrs?|months?).*)$/i;

const MASK_PLACEHOLDER = /\[(?:LINK|EMAIL|PHONE|NAME)\]/;

/**
 * Printed scheme-less "github.com/<owner>/<name>" shapes in item text.
 * The left guard blocks "mygithub.com"; a name segment may contain
 * dots but never ends on one, so sentence punctuation such as "." or
 * ")" is left unconsumed. Case-insensitive; full URLs in text match
 * too (the guard char there is "/").
 */
const PRINTED_GITHUB_REPO_RE =
  /(?:^|[^a-z0-9.])github\.com\/([a-z0-9-]+)\/([a-z0-9_-]+(?:\.[a-z0-9_-]+)*)/gi;

/**
 * Singular labels for the section kinds a proof search covered — the
 * reason says "not found in any project … item", in stored order.
 */
const KIND_SINGULAR: Readonly<Record<ProfileSectionKind, string>> = {
  education: 'education',
  projects: 'project',
  skills: 'skills',
  experience: 'experience',
  awards: 'award',
  certifications: 'certification',
  other: 'other',
};

/** Fix direction when one skill is unproven. */
const UNPROVEN_FIX_ONE =
  'Show where you used it (a project bullet, repo or course) or take it off the skills list.';

/** Fix direction when several skills in one bullet are unproven. */
const UNPROVEN_FIX_MANY =
  'Show where you used each one (a project bullet, repo or course) or take them off the skills list.';

/**
 * An item's prose fields in fixed order: heading, subheading, bullets.
 * `dates` is metadata, not prose, and is deliberately excluded — every
 * quote, proof and presence search below reads exactly these fields.
 */
function itemTexts(item: ProfileItem): string[] {
  const texts: string[] = [];
  if (item.heading !== null) {
    texts.push(item.heading);
  }
  if (item.subheading !== null) {
    texts.push(item.subheading);
  }
  texts.push(...item.bullets);
  return texts;
}

/**
 * The GitHub repo rows a check may read: source 'github', kind 'repo',
 * data narrowed again with the same schema that guarded the write
 * (GithubRepoDataSchema — what evidenceDataSchemaFor('github', 'repo')
 * returns). Everything else is ignored by design — LeetCode and
 * Codeforces rows entirely (competitive-programming profiles prove no
 * specific technology skill), 'fetch_error' rows, GitHub 'user' rows —
 * and a row that no longer parses is skipped, never thrown on.
 */
function repoRows(evidence: EvidenceItem[]): GithubRepoData[] {
  const rows: GithubRepoData[] = [];
  for (const item of evidence) {
    if (item.source !== 'github' || item.kind !== 'repo') {
      continue;
    }
    const parsed = GithubRepoDataSchema.safeParse(item.data);
    if (parsed.success) {
      rows.push(parsed.data);
    }
  }
  return rows;
}

/** "a" | "a and b" | "a, b or c" — deterministic for any length. */
function listPhrase(parts: string[], conjunction: 'and' | 'or'): string {
  if (parts.length <= 1) {
    return parts.length === 1 ? parts[0] : '';
  }
  return `${parts.slice(0, -1).join(', ')} ${conjunction} ${parts[parts.length - 1]}`;
}

/**
 * The skill tokens of one skills bullet: mask contact details (so a URL is
 * never split into "skills"), strip category labels, then split on list
 * separators, parentheses and conjunctions. Dropped: empties, prose longer
 * than MAX_SKILL_TOKEN_WORDS, level notes and category words, masker
 * placeholders, and anything still holding a ":" (an unrecognized label).
 */
function extractSkillTokens(bullet: string): string[] {
  const text = maskContactDetails(bullet, null).text.replace(
    CATEGORY_LABEL,
    '$1 ',
  );
  const tokens: string[] = [];
  for (const raw of text.split(SKILL_TOKEN_SEPARATORS)) {
    for (const piece of raw.split(SKILL_CONJUNCTIONS)) {
      const token = piece.trim().replace(/\.$/, '');
      if (
        !/[A-Za-z]/.test(token) ||
        token.includes(':') ||
        token.split(/\s+/).length > MAX_SKILL_TOKEN_WORDS ||
        NOT_A_SKILL.test(token) ||
        MASK_PLACEHOLDER.test(token)
      ) {
        continue;
      }
      tokens.push(token);
    }
  }
  return tokens;
}

/**
 * "Amazon Web Services (AWS)": one skill written twice. Pairs of
 * [long form, acronym] found in a bullet, lowercased.
 */
function acronymPairs(bullet: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const m of bullet.matchAll(/([A-Za-z][A-Za-z -]*)\(([A-Z]{2,6})\)/g)) {
    const acronym = m[2].toLowerCase();
    const words = m[1].trim().split(/[\s-]+/);
    const tail = words.slice(-acronym.length);
    if (tail.map((w) => w[0].toLowerCase()).join('') === acronym) {
      pairs.push([tail.join(' ').toLowerCase(), acronym]);
    }
  }
  return pairs;
}

/** One alphanumeric character — the skeleton's separator definition. */
function isAlphanumeric(ch: string): boolean {
  return /^[a-z0-9]$/.test(ch);
}

/**
 * Word-boundary, case-insensitive match for short tokens: the token
 * must appear with non-alphanumeric characters (or the string's edges)
 * on both sides, so "C" never matches "CSS" and "Go" never matches
 * "Google", but "C++" still matches "written in C++.".
 */
function matchesShortToken(token: string, text: string): boolean {
  const needle = token.toLowerCase();
  const haystack = text.toLowerCase();
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    const end = at + needle.length;
    const boundedBefore = at === 0 || !isAlphanumeric(haystack[at - 1]);
    const boundedAfter =
      end === haystack.length || !isAlphanumeric(haystack[end]);
    if (boundedBefore && boundedAfter) {
      return true;
    }
    at = haystack.indexOf(needle, at + 1);
  }
  return false;
}

/**
 * Skeleton containment over a corpus. An empty needle (a token of pure
 * punctuation) never proves anything — a vacuous match would invent a
 * mention.
 */
function skeletonMentions(haystacks: string[], needle: string): boolean {
  return needle.length > 0 && haystacks.some((s) => s.includes(needle));
}

/** Everything one skills token may be proven by, precomputed per run. */
interface ProofCorpus {
  /** Non-skills item texts, raw, in stored order. */
  nonSkillsTexts: string[];
  /** skeleton() per nonSkillsTexts entry, same order. */
  nonSkillsSkeletons: string[];
  /** Repo name + description texts, raw. */
  repoTexts: string[];
  /** skeleton() per repoTexts entry, same order. */
  repoSkeletons: string[];
  /** primaryLanguage and languages[].name. */
  languageNames: string[];
}

/**
 * Is this skills token shown anywhere the checks can see? (a) any item
 * text of any NON-skills section mentions it; (b) any repo row's name,
 * description or language names mention it. By length: longer than
 * SHORT_TOKEN_MAX_CHARS => skeleton containment (pdfjs's mid-word
 * spaces cannot hide a real mention); at or below => word boundary on
 * the raw text. Language names are the one exact field —
 * case-insensitive equality, so "C" is proven by the language "C" and
 * never by "CSS".
 */
function isProvenSkill(token: string, corpus: ProofCorpus): boolean {
  const lower = token.toLowerCase();
  if (corpus.languageNames.some((name) => name.toLowerCase() === lower)) {
    return true;
  }
  if (token.length <= SHORT_TOKEN_MAX_CHARS) {
    return (
      corpus.nonSkillsTexts.some((text) => matchesShortToken(token, text)) ||
      corpus.repoTexts.some((text) => matchesShortToken(token, text))
    );
  }
  const needle = skeleton(token);
  return (
    skeletonMentions(corpus.nonSkillsSkeletons, needle) ||
    skeletonMentions(corpus.repoSkeletons, needle)
  );
}

/**
 * The honest wording: names the unproven skills, then states exactly
 * what was searched — which section kinds, how many GitHub repos. It
 * never claims the user lacks a skill, only that the resume and the
 * checked repos do not show it.
 */
function unprovenSkillsReason(
  unproven: string[],
  kindLabels: string[],
  repoCount: number,
): string {
  const names = listPhrase(unproven, 'and');
  const phrase =
    unproven.length === 1
      ? `${names} is listed as a skill`
      : `${names} are listed as skills`;
  const repos =
    repoCount === 1
      ? '1 GitHub repo checked'
      : `${repoCount} GitHub repos checked`;
  let where: string;
  if (repoCount === 0) {
    where =
      'not found anywhere outside the skills section; no GitHub evidence was available';
  } else if (kindLabels.length === 0) {
    where = `not found anywhere outside the skills section, nor in the ${repos}`;
  } else {
    where = `not found in any ${listPhrase(kindLabels, 'or')} item, nor in the ${repos}`;
  }
  return `${phrase} but ${where}.`;
}

/** Everything outside the skills sections that can prove a skill. */
function proofCorpus(
  sections: ProfileSection[],
  repos: GithubRepoData[],
): { corpus: ProofCorpus; kindLabels: string[] } {
  const nonSkillsTexts: string[] = [];
  const seenKinds = new Set<ProfileSectionKind>();
  const kindLabels: string[] = [];
  for (const section of sections) {
    if (section.kind === 'skills') {
      continue;
    }
    if (!seenKinds.has(section.kind)) {
      seenKinds.add(section.kind);
      kindLabels.push(KIND_SINGULAR[section.kind]);
    }
    for (const item of section.items) {
      nonSkillsTexts.push(...itemTexts(item));
    }
  }

  const repoTexts: string[] = [];
  const languageNames: string[] = [];
  for (const repo of repos) {
    repoTexts.push(repo.name);
    if (repo.description !== null) {
      repoTexts.push(repo.description);
    }
    if (repo.primaryLanguage !== null) {
      languageNames.push(repo.primaryLanguage);
    }
    for (const language of repo.languages) {
      languageNames.push(language.name);
    }
  }

  const corpus: ProofCorpus = {
    nonSkillsTexts,
    nonSkillsSkeletons: nonSkillsTexts.map(skeleton),
    repoTexts,
    repoSkeletons: repoTexts.map(skeleton),
    languageNames,
  };

  return { corpus, kindLabels };
}

/**
 * The skills one line names that nothing in the corpus shows,
 * case-insensitively deduped, first spelling kept.
 */
function unprovenTokens(line: string, corpus: ProofCorpus): string[] {
  const unproven: string[] = [];
  const listed = new Set<string>();
  const alsoProven = new Set<string>();
  for (const [long, short] of acronymPairs(line)) {
    // Longer-than-limit forms are not tokens but still count as proof.
    if (isProvenSkill(long, corpus) || isProvenSkill(short, corpus)) {
      alsoProven.add(long);
      alsoProven.add(short);
    }
  }
  for (const token of extractSkillTokens(line)) {
    const key = token.toLowerCase();
    if (
      listed.has(key) ||
      alsoProven.has(key) ||
      isProvenSkill(token, corpus)
    ) {
      continue;
    }
    listed.add(key);
    unproven.push(token);
  }
  return unproven;
}

/**
 * P3.5 — the same unproven-skills matching, for the Improver's skills
 * cleanup: give it a skills line, get back the skills nothing shows.
 */
export function createUnprovenSkillFinder(
  sections: ProfileSection[],
  evidence: EvidenceItem[],
): (line: string) => string[] {
  const { corpus } = proofCorpus(sections, repoRows(evidence));
  return (line) => unprovenTokens(line, corpus);
}

/**
 * evidence.unproven_skills — one minor finding per skills bullet that
 * names at least one token no checked text or repo shows. The quote is
 * the bullet verbatim; the reason lists that bullet's unproven skills
 * (case-insensitively deduped, first spelling kept).
 */
function unprovenSkillsFindings(
  profile: ResumeProfile,
  repos: GithubRepoData[],
): RoastFinding[] {
  if (!profile.sections.some((section) => section.kind === 'skills')) {
    return [];
  }

  const { corpus, kindLabels } = proofCorpus(profile.sections, repos);

  const findings: RoastFinding[] = [];
  for (const section of profile.sections) {
    if (section.kind !== 'skills') {
      continue;
    }
    for (const item of section.items) {
      for (const bullet of item.bullets) {
        const unproven = unprovenTokens(bullet, corpus);
        if (unproven.length === 0) {
          continue;
        }
        findings.push({
          check: 'evidence.unproven_skills',
          category: 'evidence',
          severity: 'minor',
          quote: bullet,
          itemRef: item.id,
          neutralReason: unprovenSkillsReason(
            unproven,
            kindLabels,
            repos.length,
          ),
          fixDirection:
            unproven.length === 1 ? UNPROVEN_FIX_ONE : UNPROVEN_FIX_MANY,
        });
      }
    }
  }
  return findings;
}

/**
 * evidence.strong_repos_missing — the user's strong repos that no
 * resume item or link mentions. A repo is strong when it is neither a
 * fork nor archived and has stars >= STRONG_REPO_MIN_STARS or
 * commitCount >= STRONG_REPO_MIN_COMMITS (a null commitCount qualifies
 * via stars only). The reason states only the row's own non-null
 * numbers — never an invented field.
 */
function strongReposMissingFindings(
  profile: ResumeProfile,
  parse: ParsedResume,
  repos: GithubRepoData[],
): RoastFinding[] {
  // Presence corpus: every item text of EVERY section plus every parsed
  // link URL ("a label such as 'GitHub' hides the real URL" — the
  // annotation IS the URL). Checked per text, never joined: a join
  // could let a name straddle two items and invent a mention.
  const presenceSkeletons: string[] = [];
  for (const section of profile.sections) {
    for (const item of section.items) {
      for (const text of itemTexts(item)) {
        presenceSkeletons.push(skeleton(text));
      }
    }
  }
  for (const link of parse.links) {
    presenceSkeletons.push(skeleton(link.url));
  }

  const candidates = repos.filter(
    (repo) =>
      !repo.isFork &&
      !repo.isArchived &&
      (repo.stars >= STRONG_REPO_MIN_STARS ||
        (repo.commitCount !== null &&
          repo.commitCount >= STRONG_REPO_MIN_COMMITS)),
  );

  const missing = candidates.filter((repo) => {
    const nameSkeleton = skeleton(repo.name);
    if (nameSkeleton.length === 0) {
      // A name with no alphanumeric characters cannot be matched
      // honestly — "could not be checked", never a finding.
      return false;
    }
    return !presenceSkeletons.some((s) => s.includes(nameSkeleton));
  });

  // Strongest first: stars desc, then commitCount desc (null counts as
  // unknown, so last), then name asc in code-unit order. Full ties keep
  // stored order — Array.prototype.sort is stable in Node.
  missing.sort((a, b) => {
    if (a.stars !== b.stars) {
      return b.stars - a.stars;
    }
    const aCommits = a.commitCount ?? -1;
    const bCommits = b.commitCount ?? -1;
    if (aCommits !== bCommits) {
      return bCommits - aCommits;
    }
    if (a.name === b.name) {
      return 0;
    }
    return a.name < b.name ? -1 : 1;
  });

  return missing.slice(0, MAX_STRONG_REPO_FINDINGS).map((repo) => {
    const label = repoLabel(repo);
    const commits =
      repo.commitCount === null ? '' : ` and ${repo.commitCount} commits`;
    return {
      check: 'evidence.strong_repos_missing',
      category: 'evidence',
      severity: 'major',
      // The finding is about an absence — there is no line to
      // highlight, so quote and itemRef are null.
      quote: null,
      itemRef: null,
      neutralReason: `${label[0].toUpperCase()}${label.slice(1)} has ${repo.stars} stars${commits} but no resume item or link mentions it.`,
      fixDirection:
        'Add a project entry for it with what you built and a link to the repository.',
    };
  });
}

/**
 * How a finding names a repo. Never the owner: the GitHub username is a
 * contact detail and reasons are later sent to an LLM. Names that are
 * themselves contact-like (a *.github.io site, the profile repo, a
 * domain-shaped name) are reworded so the outgoing-prompt scan passes.
 */
function repoLabel(repo: GithubRepoData): string {
  if (/\.github\.io$/i.test(repo.name)) {
    return 'the repository for your GitHub Pages site';
  }
  if (repo.name.toLowerCase() === repo.owner.toLowerCase()) {
    return 'your GitHub profile repository';
  }
  const isSafe = (name: string) =>
    Object.values(scanForContactDetails(name)).every((n) => n === 0);
  const name = isSafe(repo.name) ? repo.name : repo.name.replace(/\./g, ' ');
  return isSafe(name)
    ? `the GitHub repository ${name}`
    : 'one of your GitHub repositories';
}

/** A line may be quoted only if it holds no contact details, raw or masked. */
function safeQuote(line: string | null): string | null {
  if (line === null || MASK_PLACEHOLDER.test(line)) {
    return null;
  }
  return Object.values(scanForContactDetails(line)).every((n) => n === 0)
    ? line
    : null;
}

/**
 * A parsed link annotation that points at exactly github.com/<owner>/
 * <name> — URL-parsed, never string-split, so a trailing slash or
 * sentence punctuation survives and a deeper path (/issues, /tree/…)
 * is not mistaken for a repo link.
 */
function githubRepoTarget(
  rawUrl: string,
): { owner: string; name: string } | null {
  // Annotation URLs arrive absolute and normalized; the punctuation
  // strip is belt-and-braces for hand-built inputs.
  const cleaned = rawUrl.trim().replace(/[)\]}.,;:!?'"\u2019\u201d>]+$/u, '');
  if (cleaned.length === 0) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    return null;
  }
  const segments = url.pathname.split('/').filter((s) => s.length > 0);
  if (segments.length !== 2) {
    return null;
  }
  return { owner: segments[0], name: segments[1] };
}

/** Case-insensitive owner/name match — how a link meets its repo row. */
function findRepoRow(
  repos: GithubRepoData[],
  owner: string,
  name: string,
): GithubRepoData | undefined {
  const o = owner.toLowerCase();
  const n = name.toLowerCase();
  return repos.find(
    (repo) => repo.owner.toLowerCase() === o && repo.name.toLowerCase() === n,
  );
}

/** One resolved repo link awaiting the README answer. */
interface NoReadmeEntry {
  repo: GithubRepoData;
  quote: string | null;
  itemRef: string | null;
  /** True once an item field (not an annotation) supplied the quote. */
  fromItemText: boolean;
}

/**
 * evidence.repo_no_readme — a GitHub repo link ON THE RESUME whose repo
 * row says hasReadme === false. hasReadme null ("could not be checked")
 * and links with no matching row never fire. README presence only —
 * its text is never fetched.
 */
function repoNoReadmeFindings(
  profile: ResumeProfile,
  parse: ParsedResume,
  repos: GithubRepoData[],
): RoastFinding[] {
  if (repos.length === 0) {
    return [];
  }

  // One finding per repo, in first-seen order: annotations first (the
  // user made them clickable — the highest signal), then printed text
  // in stored order. When a repo's link is both annotated and printed
  // in an item, the printed field is the quote — it pins the finding
  // to a resume line the user can act on.
  const byRepo = new Map<string, NoReadmeEntry>();

  const consider = (
    owner: string,
    name: string,
    quote: string | null,
    itemRef: string | null,
    fromItemText: boolean,
  ): void => {
    const repo = findRepoRow(repos, owner, name);
    if (repo === undefined || repo.hasReadme !== false) {
      return;
    }
    const key = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;
    const existing = byRepo.get(key);
    if (existing === undefined) {
      byRepo.set(key, { repo, quote, itemRef, fromItemText });
    } else if (fromItemText && !existing.fromItemText) {
      existing.quote = quote;
      existing.itemRef = itemRef;
      existing.fromItemText = true;
    }
  };

  for (const link of parse.links) {
    const target = githubRepoTarget(link.url);
    if (target !== null) {
      // link.text is itself an exact extracted line; null when no line
      // was captured — then the finding quotes null rather than
      // inventing one.
      consider(target.owner, target.name, link.text, null, false);
    }
  }

  for (const section of profile.sections) {
    for (const item of section.items) {
      for (const text of itemTexts(item)) {
        for (const match of text.matchAll(PRINTED_GITHUB_REPO_RE)) {
          consider(match[1], match[2], text, item.id, true);
        }
      }
    }
  }

  return [...byRepo.values()].map((entry) => ({
    check: 'evidence.repo_no_readme',
    category: 'evidence',
    severity: 'minor',
    quote: safeQuote(entry.quote),
    itemRef: entry.itemRef,
    neutralReason: `The resume links to ${repoLabel(entry.repo)}, which does not have a README.`,
    fixDirection:
      'Add a README to the repository describing what the project does.',
  }));
}

/**
 * The three evidence checks, in order: unproven skills (per skills
 * bullet, stored order), missing strong repos (strongest first, at
 * most MAX_STRONG_REPO_FINDINGS), repo links without a README
 * (first-seen order). A clean input returns []; evidence problems are
 * skipped, never thrown on.
 */
export function checkEvidence(input: EvidenceCheckInput): RoastFinding[] {
  const repos = repoRows(input.evidence);
  return [
    ...unprovenSkillsFindings(input.profile, repos),
    ...strongReposMissingFindings(input.profile, input.parse, repos),
    ...repoNoReadmeFindings(input.profile, input.parse, repos),
  ];
}
