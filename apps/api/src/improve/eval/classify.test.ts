import type { ProfileSection, ReportFinding } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  cutDown,
  fixTypos,
  type GateInput,
  gatePasses,
  handEdit,
  hasFixPath,
  locateFinding,
  missingKind,
  OUTCOMES,
  removeTerms,
  repoFor,
  retypeCandidate,
  routeFinding,
  stillFlagged,
  swapRange,
  tally,
} from './classify';

const SECTIONS: ProfileSection[] = [
  {
    kind: 'experience',
    title: 'Experience',
    items: [
      {
        id: 'experience:1',
        heading: 'Intern at Acme',
        subheading: 'Platform team',
        dates: 'May 2025 - Jan 2025',
        bullets: ['Wrote **unit** tests for the billing module'],
      },
    ],
  },
  { kind: 'other', title: 'Hobbies', items: [], hidden: true },
];

const finding = (
  quote: string,
  check: string,
  category: ReportFinding['category'] = 'content',
  itemRef: string | null = 'experience:1',
): ReportFinding => ({
  check,
  category,
  severity: 'minor',
  quote,
  itemRef,
  neutralReason: 'reason',
  fixDirection: 'fix',
});

describe('locateFinding', () => {
  it('finds a bullet through bold markers, then fields, then titles', () => {
    const at = (quote: string, itemRef: string | null = 'experience:1') =>
      locateFinding(SECTIONS, { quote, itemRef })?.kind;
    expect(at('unit tests')).toBe('bullet');
    expect(at('Intern at Acme')).toBe('heading');
    expect(at('Platform')).toBe('subheading');
    expect(at('May 2025')).toBe('dates');
    expect(at('Experience', null)).toBe('title');
    expect(at('Hobbies', null)).toBeUndefined();
    expect(at('')).toBeUndefined();
  });
});

describe('routeFinding', () => {
  const route = (f: ReportFinding) =>
    routeFinding(f, locateFinding(SECTIONS, f)).kind;

  it('routes by check first, then by where the quote sits', () => {
    expect(route(finding('unit tests', 'analysis.experience'))).toBe('bullet');
    expect(route(finding('Intern at Acme', 'analysis.experience'))).toBe(
      'field',
    );
    expect(route(finding('unit tests', 'text.date_consistency'))).toBe('dates');
    expect(route(finding('', 'structure.page_count'))).toBe('page_count');
    expect(route(finding('', 'structure.missing_sections'))).toBe(
      'missing_section',
    );
    expect(route(finding('', 'evidence.repo_no_readme'))).toBe('no_readme');
    expect(route(finding('', 'evidence.strong_repos_missing'))).toBe(
      'strong_repo',
    );
    expect(
      route({
        ...finding(
          'Intern at Acme',
          'analysis.projects',
          'missing_information',
        ),
        neutralReason: 'There is no project link.',
      }),
    ).toBe('missing_link');
    expect(route(finding('not on it', 'analysis.projects'))).toBe(
      'no_fix_path',
    );
  });
});

describe('structural helpers', () => {
  it('reads the missing kind and picks a section to re-type', () => {
    expect(missingKind('Use a standard heading such as "Projects".')).toBe(
      'projects',
    );
    expect(missingKind('Add an Education section.')).toBe('education');
    expect(missingKind('Tighten it.')).toBeNull();
    const section = (kind: ProfileSection['kind'], title: string) => ({
      kind,
      title,
      items: [],
    });
    const sections = [
      section('other', 'Summary'),
      section('other', 'Hobbies'),
      section('other', 'Things I Built'),
    ];
    expect(retypeCandidate(sections, 'projects')).toBe(2);
    expect(retypeCandidate(sections, 'education')).toBe(1);
    expect(retypeCandidate(sections.slice(0, 1), 'projects')).toBe(-1);
  });

  it('matches a strong-repo reason to its repo', () => {
    const repo = (name: string, stars: number) => ({
      name,
      owner: 'o',
      htmlUrl: `https://github.com/o/${name}`,
      description: null,
      stars,
      primaryLanguage: null,
      languages: [],
      isFork: false,
      isArchived: false,
      pushedAt: null,
      lastCommit: null,
      commitCount: null,
      hasReadme: null,
    });
    const repos = [repo('db', 12), repo('tiny-db', 12), repo('other', 3)];
    const reason =
      'The GitHub repository tiny-db has 12 stars but no resume item or link mentions it.';
    expect(repoFor(reason, repos)?.name).toBe('tiny-db');
    expect(repoFor('nothing', repos)).toBeNull();
  });
});

describe('hand edits', () => {
  it('corrects typos without touching other words', () => {
    expect(fixTypos('i acheived the the goal in iOS, i.e. a[i]')).toBe(
      'I achieved the goal in iOS, i.e. a[i]',
    );
  });

  it('removes whole terms only', () => {
    expect(removeTerms('Skills: C, C++, Kafka, CSS', ['C', 'Kafka'])).toBe(
      'Skills: C++, CSS',
    );
  });

  it('cuts an over-long line down', () => {
    const long = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
    expect(cutDown(long).split(' ')).toHaveLength(25);
  });

  it('swaps an inverted range', () => {
    expect(swapRange('May 2025 - Jan 2025')).toBe('Jan 2025 - May 2025');
    expect(swapRange('2025')).toBeNull();
  });

  it('offers only edits that add no fact', () => {
    const of = (check: string, category: ReportFinding['category']) => ({
      check,
      category,
    });
    expect(
      handEdit(of('analysis.other', 'unnecessary_content'), 'Chess', []),
    ).toEqual({ action: 'delete' });
    expect(
      handEdit(of('analysis.projects', 'content'), 'Made an app', []),
    ).toBeNull();
    expect(
      handEdit(of('text.bullet_length', 'content'), 'Did stuff', []),
    ).toEqual({ action: 'delete' });
    expect(
      handEdit(of('text.buzzwords', 'content'), 'Passionate developer', []),
    ).toEqual({ action: 'edit_text', text: 'developer' });
    expect(
      handEdit(of('evidence.unproven_skills', 'evidence'), 'Kafka', ['Kafka']),
    ).toEqual({ action: 'delete' });
    expect(
      handEdit(of('analysis.projects', 'errors'), 'Fine line', []),
    ).toBeNull();
  });
});

describe('outcomes and gate', () => {
  it('matches a re-run check against the changed lines only', () => {
    const rechecked = [
      { check: 'text.typos', quote: 'teh line', itemRef: 'a' },
    ];
    const of = { check: 'text.typos', itemRef: 'a' };
    expect(stillFlagged(rechecked, of, ['teh  line'])).toBe(true);
    expect(stillFlagged(rechecked, of, ['the line'])).toBe(false);
    expect(stillFlagged(rechecked, of, [])).toBe(false);
  });

  it('counts which outcomes have a fix path', () => {
    expect(OUTCOMES.filter((o) => !hasFixPath(o))).toEqual([
      'no_change',
      'refused',
      'still_flagged',
      'no_fix_path',
      'error',
      'not_run',
    ]);
    expect(tally(['b', 'a', 'b'])).toBe('a=1 b=2');
    expect(tally([])).toBe('none');
  });

  it('passes only when everything holds', () => {
    const good: GateInput = {
      resumes: 1,
      failed: 0,
      outcomes: ['fixed', 'outside_app'],
      privacyHits: 0,
      invented: 0,
      parseBacks: ['passed', 'passed'],
    };
    expect(gatePasses(good)).toBe(true);
    for (const bad of [
      { resumes: 0 },
      { failed: 1 },
      { outcomes: ['refused' as const] },
      { privacyHits: 1 },
      { invented: 1 },
      { parseBacks: ['unchecked'] },
    ]) {
      expect(gatePasses({ ...good, ...bad })).toBe(false);
    }
  });
});
