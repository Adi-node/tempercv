import type {
  ParsedResume,
  ProfileItem,
  ProfileSection,
  ProfileSectionKind,
  ResumeProfile,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  BULLET_MAX_CHARS,
  BULLET_MAX_WORDS,
  BULLET_MIN_WORDS,
  BUZZWORDS,
  checkText,
  TYPO_CORRECTIONS,
} from './text';
import type { RuleCheckInput } from './types';

/** One synthetic page — the minimum a real parse ever has. */
function page(): ParsedResume['pages'] {
  return [{ number: 1, lines: ['synthetic line'] }];
}

/** A synthetic item; only the overrides are interesting. */
function item(id: string, overrides: Partial<ProfileItem> = {}): ProfileItem {
  return {
    id,
    heading: null,
    subheading: null,
    dates: null,
    bullets: [],
    ...overrides,
  };
}

/** A synthetic section of the given kind. */
function section(
  kind: ProfileSectionKind,
  title: string,
  items: ProfileItem[],
): ProfileSection {
  return { kind, title, items };
}

/** A RuleCheckInput whose parse is always the clean minimum. */
function input(sections: ProfileSection[]): RuleCheckInput {
  const parse: ParsedResume = {
    pages: page(),
    text: 'synthetic text',
    links: [],
    warnings: [],
  };
  const profile: ResumeProfile = {
    sections,
    // Contact is deliberately null-and-empty: the checks must never
    // read it, and this input must not depend on it.
    contact: { name: null, email: null, phone: null, links: [] },
    warnings: [],
  };
  return { profile, parse };
}

/** One experience item whose only interesting field is `dates`. */
function datedItem(dates: string): ProfileItem {
  return item('exp:1', { heading: 'Intern at Sample Corp', dates });
}

/** A bullet with exactly n words, far under the character cap. */
function wordBullet(n: number): string {
  return Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
}

/** Word count of a synthetic bullet, for boundary sanity checks. */
function wordCount(text: string): number {
  return text.trim().split(/\s+/).length;
}

describe('text.date_consistency — inverted ranges', () => {
  it('flags an inverted month range and quotes the dates verbatim', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          item('exp:1', {
            heading: 'Intern at Sample Corp',
            dates: 'Aug 2024 – Jun 2023',
          }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.date_consistency',
      category: 'errors',
      severity: 'major',
      quote: 'Aug 2024 – Jun 2023',
      itemRef: 'exp:1',
    });
    // The reason names the two ends exactly as the resume printed them.
    expect(findings[0].neutralReason).toContain('(Jun 2023)');
    expect(findings[0].neutralReason).toContain('(Aug 2024)');
    expect(findings[0].fixDirection.length).toBeGreaterThan(0);
  });

  it('flags inverted bare years', () => {
    const findings = checkText(
      input([section('experience', 'EXPERIENCE', [datedItem('2024-2023')])]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.date_consistency',
      category: 'errors',
      severity: 'major',
      quote: '2024-2023',
    });
    expect(findings[0].neutralReason).toContain('(2024)');
    expect(findings[0].neutralReason).toContain('(2023)');
  });

  it('flags an inverted full-month range with an em dash', () => {
    expect(
      checkText(
        input([
          section('experience', 'EXPERIENCE', [
            datedItem('June 2024 — June 2023'),
          ]),
        ]),
      ),
    ).toHaveLength(1);
  });

  it('flags an inverted abbreviated range with a bare hyphen', () => {
    expect(
      checkText(
        input([
          section('experience', 'EXPERIENCE', [datedItem('Jun 2024-Jun 2023')]),
        ]),
      ),
    ).toHaveLength(1);
  });

  it('flags an inverted MM/YYYY range joined by "to"', () => {
    expect(
      checkText(
        input([
          section('experience', 'EXPERIENCE', [
            datedItem('07/2024 to 06/2023'),
          ]),
        ]),
      ),
    ).toHaveLength(1);
  });

  it('flags an inverted month range joined by "to"', () => {
    expect(
      checkText(
        input([
          section('experience', 'EXPERIENCE', [
            datedItem('Jun 2024 to Jun 2023'),
          ]),
        ]),
      ),
    ).toHaveLength(1);
  });

  it('flags a mixed-precision inversion when the years alone decide it', () => {
    // End "2021" is at latest Dec 2021; start "Jun 2023" is June 2023
    // — every reading agrees the end is before the start.
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [datedItem('Jun 2023 – 2021')]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('(2021)');
    expect(findings[0].neutralReason).toContain('(Jun 2023)');
  });

  it('stays silent when mixed precision leaves the order unsure', () => {
    // A bare year spans all twelve of its months, so "Feb 2023 - 2023"
    // and "Jun 2023 - 2023" are not provably inverted.
    expect(
      checkText(
        input([
          section('experience', 'EXPERIENCE', [
            datedItem('Feb 2023 – 2023'),
            datedItem('Jun 2023 - 2023'),
          ]),
        ]),
      ),
    ).toEqual([]);
  });

  it('flags inverted education dates too', () => {
    const findings = checkText(
      input([
        section('education', 'EDUCATION', [
          item('edu:1', {
            heading: 'B.Tech, Sample Institute',
            dates: '2026-2022',
          }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.date_consistency',
      category: 'errors',
      severity: 'major',
      itemRef: 'edu:1',
    });
  });
});

describe('text.date_consistency — correct and open ranges', () => {
  it('reads every listed non-inverted range form without a finding', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          datedItem('2022-2023'),
          datedItem('Jun 2023 – Aug 2024'),
          datedItem('Jun 2023-Aug 2024'),
          datedItem('06/2023 – 08/2024'),
        ]),
      ]),
    );
    expect(findings).toEqual([]);
  });

  it('reads single dates without a finding', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          datedItem('2023'),
          datedItem('Jun 2023'),
          datedItem('June 2023'),
          datedItem('Jun. 2023'),
          datedItem('06/2023'),
        ]),
      ]),
    );
    expect(findings).toEqual([]);
  });

  it('treats Present and Current as open ends, never comparable', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          datedItem('2023 – Present'),
          datedItem('Jun 2023 to Present'),
          datedItem('2023 - Current'),
          datedItem('Present'),
        ]),
      ]),
    );
    expect(findings).toEqual([]);
  });

  it('stays silent on unparseable dates', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          datedItem('Jun'),
          datedItem('13/2023'),
          datedItem('2023-06-15'),
          datedItem('Foo – Bar'),
          datedItem('Somewhere 2023'),
          datedItem('Jun 2023 and Aug 2024'),
        ]),
      ]),
    );
    expect(findings).toEqual([]);
  });
});

describe('text.date_consistency — missing dates', () => {
  it('experience without dates: major missing information, quote = heading', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          item('exp:1', { heading: 'Intern at Sample Corp' }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.date_consistency',
      category: 'missing_information',
      severity: 'major',
      quote: 'Intern at Sample Corp',
      itemRef: 'exp:1',
    });
    expect(findings[0].neutralReason).toContain('experience');
    expect(findings[0].fixDirection.length).toBeGreaterThan(0);
  });

  it('education without dates: minor missing information', () => {
    const findings = checkText(
      input([
        section('education', 'EDUCATION', [
          item('edu:1', { heading: 'B.Tech, Sample Institute' }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.date_consistency',
      category: 'missing_information',
      severity: 'minor',
      quote: 'B.Tech, Sample Institute',
      itemRef: 'edu:1',
    });
    expect(findings[0].neutralReason).toContain('education');
  });

  it('falls back to the first bullet when the heading is null', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          item('exp:1', { bullets: ['Supported the platform team daily'] }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBe('Supported the platform team daily');
    expect(findings[0].itemRef).toBe('exp:1');
  });

  it('never date-checks projects, skills, awards, certifications or other', () => {
    const findings = checkText(
      input(
        (
          ['projects', 'skills', 'awards', 'certifications', 'other'] as const
        ).map((kind) =>
          section(kind, kind.toUpperCase(), [
            item(`${kind}:1`, { heading: 'Synthetic item' }),
          ]),
        ),
      ),
    );
    expect(findings).toEqual([]);
  });

  it('skips the finding when the item holds no quotable text at all', () => {
    // An upstream-dropped shape (empty items never survive profile
    // extraction) — there is no line to highlight, so nothing reports.
    const findings = checkText(
      input([
        section('education', 'EDUCATION', [
          item('edu:1', { heading: '', bullets: [''] }),
        ]),
      ]),
    );
    expect(findings).toEqual([]);
  });
});

describe('text.bullet_length', () => {
  // The boundary tests live in an 'other' section so ONLY the bullet
  // check can fire — an experience item without dates would add its
  // own finding and muddy the counts.
  function bulletInput(bullets: string[]): RuleCheckInput {
    return input([section('other', 'SYNTHETIC', [item('i1', { bullets })])]);
  }

  it('stays silent at exactly 30 words', () => {
    const bullet = wordBullet(BULLET_MAX_WORDS);
    expect(wordCount(bullet)).toBe(BULLET_MAX_WORDS);
    expect(checkText(bulletInput([bullet]))).toEqual([]);
  });

  it('flags 31 words — the word count alone drives it', () => {
    const bullet = wordBullet(BULLET_MAX_WORDS + 1);
    const findings = checkText(bulletInput([bullet]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.bullet_length',
      category: 'content',
      severity: 'minor',
      quote: bullet,
      itemRef: 'i1',
    });
    expect(findings[0].neutralReason).toContain('31 words long');
    expect(findings[0].neutralReason).toContain('characters');
    expect(findings[0].fixDirection).not.toContain('Expand');
  });

  it('stays silent at exactly 200 characters', () => {
    const bullet = `${'a'.repeat(66)} ${'b'.repeat(66)} ${'c'.repeat(66)}`;
    expect(bullet.length).toBe(BULLET_MAX_CHARS);
    expect(checkText(bulletInput([bullet]))).toEqual([]);
  });

  it('flags 201 characters — the character count alone drives it', () => {
    const bullet = `${'a'.repeat(67)} ${'b'.repeat(67)} ${'c'.repeat(65)}`;
    expect(bullet.length).toBe(BULLET_MAX_CHARS + 1);
    const findings = checkText(bulletInput([bullet]));
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('201 characters');
  });

  it('flags a 2-word bullet', () => {
    const findings = checkText(bulletInput(['Shipped it']));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.bullet_length',
      category: 'content',
      severity: 'minor',
      quote: 'Shipped it',
    });
    expect(findings[0].neutralReason).toContain('only 2 words');
    expect(findings[0].fixDirection).not.toContain('Split');
  });

  it('flags a 1-word bullet with a singular reason', () => {
    const findings = checkText(bulletInput(['Shipped']));
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('only 1 word');
  });

  it('stays silent at 3 words', () => {
    expect(checkText(bulletInput(['Shipped the module']))).toEqual([]);
  });

  it('reports over-length once for a bullet that is both long and short-worded', () => {
    // One 250-character word: both rules' conditions hold, but one
    // finding per bullet is the contract — over-length wins.
    const findings = checkText(bulletInput(['x'.repeat(250)]));
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('250 characters');
  });

  it('checks bullets in every section, not just experience', () => {
    const findings = checkText(
      input([
        section('skills', 'SKILLS', [
          item('skl:1', { bullets: ['Two words'] }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].itemRef).toBe('skl:1');
  });

  it('skips blank bullets silently', () => {
    expect(checkText(bulletInput(['', '   ']))).toEqual([]);
  });
});

describe('text.buzzwords', () => {
  it('flags every documented entry', () => {
    for (const entry of BUZZWORDS) {
      const findings = checkText(
        input([
          section('other', 'SYNTHETIC', [item('i1', { heading: entry })]),
        ]),
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        check: 'text.buzzwords',
        category: 'content',
        severity: 'minor',
        quote: entry,
        itemRef: 'i1',
      });
      expect(findings[0].neutralReason).toContain(entry);
      expect(findings[0].fixDirection.length).toBeGreaterThan(0);
    }
  });

  it('matches whole words only — near misses stay silent', () => {
    const nearMisses = [
      'Works passionately on many projects',
      'Improved team players cooperation',
      'Counted synergies in reviews',
      'Refactored dynamically loaded modules',
      'Drove innovation sprints',
      'Showed dedication beyond the role',
    ];
    for (const line of nearMisses) {
      expect(
        checkText(
          input([
            section('other', 'SYNTHETIC', [item('i1', { heading: line })]),
          ]),
        ),
      ).toEqual([]);
    }
  });

  it('flags a section title with itemRef null', () => {
    const findings = checkText(
      input([section('other', 'DYNAMIC PROFILE', [item('i1')])]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.buzzwords',
      category: 'content',
      severity: 'minor',
      quote: 'DYNAMIC PROFILE',
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('dynamic');
  });

  it('lists every matched entry in list order', () => {
    const findings = checkText(
      input([
        section('other', 'SYNTHETIC', [
          item('i1', { heading: 'A hardworking team player' }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('hardworking, team player');
  });

  it('reports one finding per line', () => {
    const findings = checkText(
      input([
        section('other', 'SYNTHETIC', [
          item('i1', {
            heading: 'A hardworking developer',
            bullets: ['Known as a team player'],
          }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.quote)).toEqual([
      'A hardworking developer',
      'Known as a team player',
    ]);
  });
});

describe('text.typos', () => {
  it('flags every dictionary misspelling with its correction', () => {
    for (const [typo, correction] of Object.entries(TYPO_CORRECTIONS)) {
      const findings = checkText(
        input([
          section('other', 'SYNTHETIC', [
            item('i1', { bullets: [`Led ${typo} work`] }),
          ]),
        ]),
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        check: 'text.typos',
        category: 'errors',
        severity: 'minor',
        quote: `Led ${typo} work`,
        itemRef: 'i1',
      });
      expect(findings[0].neutralReason).toContain(
        `"${typo}" should be "${correction}"`,
      );
    }
  });

  it('matches dictionary entries case-insensitively', () => {
    const findings = checkText(
      input([
        section('other', 'SYNTHETIC', [
          item('i1', { bullets: ['Recieved strong praise'] }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain(
      '"recieved" should be "received"',
    );
  });

  it('flags doubled words, case-insensitively', () => {
    const lines = [
      ['Managed the the inventory', 'the word "the" is doubled'],
      ['Shipped and and logged', 'the word "and" is doubled'],
      ['The the report', 'the word "the" is doubled'],
    ] as const;
    for (const [line, fragment] of lines) {
      const findings = checkText(
        input([section('other', 'SYNTHETIC', [item('i1', { heading: line })])]),
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        check: 'text.typos',
        category: 'errors',
        severity: 'minor',
        quote: line,
        itemRef: 'i1',
      });
      expect(findings[0].neutralReason).toContain(fragment);
    }
  });

  it('does not flag "sand and gravel" — doubling needs both words whole', () => {
    expect(
      checkText(
        input([
          section('other', 'SYNTHETIC', [
            item('i1', { heading: 'Sand and gravel mixes' }),
          ]),
        ]),
      ),
    ).toEqual([]);
  });

  it('flags a lowercase pronoun i', () => {
    for (const line of ['i built a parser', 'and i shipped it']) {
      const findings = checkText(
        input([section('other', 'SYNTHETIC', [item('i1', { heading: line })])]),
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].neutralReason).toContain(
        'the pronoun "i" should be "I"',
      );
    }
  });

  it('does not flag an uppercase I', () => {
    expect(
      checkText(
        input([
          section('other', 'SYNTHETIC', [
            item('i1', { heading: 'I built a parser' }),
          ]),
        ]),
      ),
    ).toEqual([]);
  });

  it('does not flag i.e. — mid-line or line-initial', () => {
    for (const line of [
      'Used i.e. fewer imports',
      'i.e. this reads fine',
      'Trained models, i.e, tuned weights',
    ]) {
      expect(
        checkText(
          input([
            section('other', 'SYNTHETIC', [item('i1', { heading: line })]),
          ]),
        ),
      ).toEqual([]);
    }
  });

  it('does not flag roman-numeral list markers opening a line', () => {
    for (const line of [
      'i. Built a parser',
      'i) Built a parser',
      'i, Built a parser',
    ]) {
      expect(
        checkText(
          input([
            section('other', 'SYNTHETIC', [item('i1', { heading: line })]),
          ]),
        ),
      ).toEqual([]);
    }
  });

  it('does not flag i inside words such as iOS or AI', () => {
    expect(
      checkText(
        input([
          section('other', 'SYNTHETIC', [
            item('i1', { heading: 'Shipped iOS and AI tools' }),
          ]),
        ]),
      ),
    ).toEqual([]);
  });

  it('lists every suspect on one line in a single finding', () => {
    const findings = checkText(
      input([
        section('other', 'SYNTHETIC', [
          item('i1', { bullets: ['i recieved the the acheived results'] }),
        ]),
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'text.typos',
      category: 'errors',
      severity: 'minor',
      quote: 'i recieved the the acheived results',
      itemRef: 'i1',
    });
    expect(findings[0].neutralReason).toContain('the word "the" is doubled');
    expect(findings[0].neutralReason).toContain(
      'the pronoun "i" should be "I"',
    );
    expect(findings[0].neutralReason).toContain(
      '"recieved" should be "received"',
    );
    expect(findings[0].neutralReason).toContain(
      '"acheived" should be "achieved"',
    );
    expect(findings[0].fixDirection.length).toBeGreaterThan(0);
  });
});

describe('checkText — integration', () => {
  /** A profile where every line passes every text check. */
  function cleanSections(): ProfileSection[] {
    return [
      section('education', 'EDUCATION', [
        item('edu:1', {
          heading: 'B.Tech, Sample Institute',
          dates: '2022-2026',
        }),
      ]),
      section('experience', 'EXPERIENCE', [
        item('exp:1', {
          heading: 'Intern at Sample Corp',
          subheading: 'Backend intern',
          dates: 'Jun 2025 - Aug 2025',
          bullets: [
            'Built a resume parser that handled three PDF layouts',
            'Cut upload failures by testing against ten sample resumes',
          ],
        }),
      ]),
      section('projects', 'PROJECTS', [
        item('prj:1', {
          heading: 'Resume Roaster',
          dates: '2025',
          bullets: ['Wrote the quote-verification pass for roast findings'],
        }),
      ]),
      section('skills', 'SKILLS', [
        item('skl:1', { heading: 'TypeScript, Node, Postgres' }),
      ]),
    ];
  }

  it('returns [] for a fully clean profile', () => {
    expect(checkText(input(cleanSections()))).toEqual([]);
  });

  it('returns [] for an empty profile', () => {
    expect(checkText(input([]))).toEqual([]);
  });

  it('is deterministic — the same resume gives the same roast', () => {
    const messy = input([
      section('experience', 'EXPERIENCE', [
        item('exp:1', {
          heading: 'A hardworking developer',
          dates: null,
          bullets: [wordBullet(31), 'i recieved it'],
        }),
      ]),
    ]);
    expect(checkText(messy)).toEqual(checkText(messy));
  });

  it('never reads contact — no finding carries contact text', () => {
    const parse: ParsedResume = {
      pages: page(),
      text: 'synthetic text',
      links: [],
      warnings: [],
    };
    const profile: ResumeProfile = {
      sections: [
        section('experience', 'EXPERIENCE', [
          item('exp:1', {
            heading: 'Intern at Sample Corp',
            dates: null,
            bullets: ['Shipped the the parser'],
          }),
        ]),
      ],
      contact: {
        name: 'Sentinel Name',
        email: 'sentinel@example.com',
        phone: '555-000-0000',
        links: [
          { label: 'Sentinel Label', url: 'https://sentinel.example.com/x' },
        ],
      },
      warnings: [],
    };
    const findings = checkText({ profile, parse });
    expect(findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(findings)).not.toContain('Sentinel');
    expect(JSON.stringify(findings)).not.toContain('sentinel');
  });

  it('emits the four checks in a fixed order', () => {
    const findings = checkText(
      input([
        section('experience', 'EXPERIENCE', [
          item('exp:1', {
            heading: 'A hardworking developer',
            dates: null,
            bullets: [wordBullet(31), 'i recieved it'],
          }),
        ]),
      ]),
    );
    expect(findings.map((f) => f.check)).toEqual([
      'text.date_consistency',
      'text.bullet_length',
      'text.buzzwords',
      'text.typos',
    ]);
    // Each finding still points at the same item.
    expect(findings.every((f) => f.itemRef === 'exp:1')).toBe(true);
  });
});

describe('thresholds and lists', () => {
  it('exposes the documented constants', () => {
    expect(BULLET_MAX_WORDS).toBe(30);
    expect(BULLET_MAX_CHARS).toBe(200);
    expect(BULLET_MIN_WORDS).toBe(2);
  });

  it('keeps the documented starter lists', () => {
    expect(BUZZWORDS).toContain('team player');
    expect(BUZZWORDS).toContain('think outside the box');
    expect(BUZZWORDS).toContain('hardworking professional');
    // Passive voice is the LLM rubric's judgment (P2.3), never a word.
    expect(BUZZWORDS).not.toContain('responsible for');
    expect(TYPO_CORRECTIONS.acheived).toBe('achieved');
    expect(TYPO_CORRECTIONS.enviromnent).toBe('environment');
    expect(TYPO_CORRECTIONS.seperate).toBe('separate');
  });
});

describe('false-positive regressions', () => {
  const run = (bullet: string) =>
    checkText(
      input([
        section('projects', 'PROJECTS', [
          item('projects:1', { bullets: [bullet] }),
        ]),
      ]),
    );

  it.each([
    'Solved many dynamic programming problems on arrays',
    'Spawned a dedicated thread per client socket',
    'Printed squares for i in range n',
    'Swapped arr[i] with arr[j] when i < j held',
  ])('stays silent on %s', (bullet) => {
    expect(run(bullet)).toEqual([]);
  });

  it.each([
    'A dynamic and dedicated student seeking roles',
    'The app that i built for campus events',
  ])('still flags %s', (bullet) => {
    expect(run(bullet).length).toBeGreaterThan(0);
  });

  it.each([
    { heading: 'SDE Intern, Jun 2024 - Aug 2024' },
    { heading: 'SDE Intern', subheading: "Sample Corp (Jun'24)" },
  ])('a date in the heading is not missing: %o', (fields) => {
    expect(
      checkText(
        input([
          section('experience', 'EXPERIENCE', [item('experience:1', fields)]),
        ]),
      ),
    ).toEqual([]);
  });
});
