import {
  type EvidenceItem,
  type GithubRepoData,
  type ParsedResume,
  type ProfileItem,
  type ProfileSection,
  type ProfileSectionKind,
  type ResumeProfile,
  scanForContactDetails,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  checkEvidence,
  MAX_SKILL_TOKEN_WORDS,
  MAX_STRONG_REPO_FINDINGS,
  SHORT_TOKEN_MAX_CHARS,
  STRONG_REPO_MIN_COMMITS,
  STRONG_REPO_MIN_STARS,
} from './evidence';
import type { EvidenceCheckInput } from './types';

/** A synthetic item — ids follow the profile builder's `<kind>:<n>` shape. */
function item(
  id: string,
  fields: {
    heading?: string | null;
    subheading?: string | null;
    bullets?: string[];
  } = {},
): ProfileItem {
  return {
    id,
    heading: fields.heading ?? null,
    subheading: fields.subheading ?? null,
    dates: null,
    bullets: fields.bullets ?? [],
  };
}

/** A section of the given kind holding exactly these items. */
function section(
  kind: ProfileSectionKind,
  items: ProfileItem[],
): ProfileSection {
  return { kind, title: `SYNTHETIC ${kind.toUpperCase()}`, items };
}

/** A GitHub repo fixture: every optional fact null unless overridden. */
function repo(overrides: Partial<GithubRepoData> = {}): GithubRepoData {
  return {
    name: 'sample-repo',
    owner: 'sample-user',
    htmlUrl: 'https://github.com/sample-user/sample-repo',
    description: null,
    stars: 0,
    primaryLanguage: null,
    languages: [],
    isFork: false,
    isArchived: false,
    pushedAt: null,
    lastCommit: null,
    commitCount: null,
    hasReadme: null,
    ...overrides,
  };
}

/** One evidence row wrapping a repo fixture. */
function repoRow(data: GithubRepoData): EvidenceItem {
  return {
    id: `row-${data.owner}-${data.name}`,
    source: 'github',
    kind: 'repo',
    data,
    fetchedAt: '2026-12-22T00:00:00.000Z',
  };
}

/** An EvidenceCheckInput with empty defaults. Contact never matters. */
function input(
  overrides: {
    sections?: ResumeProfile['sections'];
    links?: ParsedResume['links'];
    evidence?: EvidenceItem[];
  } = {},
): EvidenceCheckInput {
  return {
    profile: {
      sections: overrides.sections ?? [],
      // Deliberately null-and-empty: the checks must never read it.
      contact: { name: null, email: null, phone: null, links: [] },
      warnings: [],
    },
    parse: {
      pages: [{ number: 1, lines: ['synthetic line'] }],
      text: 'synthetic text',
      links: overrides.links ?? [],
      warnings: [],
    },
    evidence: overrides.evidence ?? [],
  };
}

describe('evidence.unproven_skills', () => {
  it('returns [] when there is no skills section', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('projects', [item('projects:1', { heading: 'Sample' })]),
        ],
      }),
    );
    expect(findings).toEqual([]);
  });

  it('proves a token via project item text and flags only the unproven one', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Python, React'] })]),
          section('projects', [
            item('projects:1', {
              bullets: ['Built the API in Python with FastAPI'],
            }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'evidence.unproven_skills',
      category: 'evidence',
      severity: 'minor',
      quote: 'Python, React',
      itemRef: 'skills:1',
    });
    expect(findings[0].neutralReason).toBe(
      'React is listed as a skill but not found anywhere outside the skills section; no GitHub evidence was available.',
    );
    expect(findings[0].fixDirection).toContain('skills list');
  });

  it('proves a token via a repo language name', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Python, Rust'] })]),
          section('projects', [
            item('projects:1', { bullets: ['Built a website with HTML'] }),
          ]),
        ],
        evidence: [
          repoRow(repo({ languages: [{ name: 'Python', share: 1 }] })),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBe('Python, Rust');
    expect(findings[0].neutralReason).toBe(
      'Rust is listed as a skill but not found in any project item, nor in the 1 GitHub repo checked.',
    );
  });

  it('proves a token via a repo description by skeleton match', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Docker'] })]),
        ],
        evidence: [
          repoRow(repo({ description: 'Containerized with Docker Compose' })),
        ],
      }),
    );
    expect(findings).toEqual([]);
  });

  it('does not let a short token hide inside a longer word (C vs CSS)', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['C, CSS'] })]),
          section('projects', [
            item('projects:1', { bullets: ['Created a CSS theme'] }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBe('C, CSS');
    expect(findings[0].neutralReason).toContain('C is listed as a skill');
  });

  it('proves a short token by an exactly-equal repo language (C via language C)', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['C, CSS'] })]),
          section('projects', [
            item('projects:1', { bullets: ['Created a CSS theme'] }),
          ]),
        ],
        evidence: [repoRow(repo({ primaryLanguage: 'C' }))],
      }),
    );
    expect(findings).toEqual([]);
  });

  it('splits on separators, strips category prefixes and drops prose tokens', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [
            item('skills:1', {
              bullets: [
                'Languages: Python, Web: React/Next.js',
                'Familiar with machine learning pipelines end to end',
              ],
            }),
          ]),
          section('projects', [
            item('projects:1', { bullets: ['Wrote Python scripts'] }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBe('Languages: Python, Web: React/Next.js');
    expect(findings[0].neutralReason).toContain(
      'React and Next.js are listed as skills',
    );
  });

  it('makes one finding per bullet, quoting it verbatim, deduped per bullet', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [
            item('skills:1', {
              bullets: ['Python, Python, React', 'Docker'],
            }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(2);
    expect(findings[0].quote).toBe('Python, Python, React');
    expect(findings[0].neutralReason).toContain(
      'Python and React are listed as skills',
    );
    expect(findings[1].quote).toBe('Docker');
    expect(findings.map((f) => f.itemRef)).toEqual(['skills:1', 'skills:1']);
  });

  it('splits "and"-joined list entries so each skill is judged on its own', () => {
    // "Python, Java and C++" is the canonical fresher skills line; the
    // conjunction must not glue "Java and C++" into one unprovable token.
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [
            item('skills:1', {
              bullets: ['Languages: Python, Java and C++'],
            }),
          ]),
          section('projects', [
            item('projects:1', { bullets: ['Built a Java CLI tool'] }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain(
      'Python and C++ are listed as skills',
    );
    expect(findings[0].neutralReason).not.toContain('Java');
  });

  it('splits ampersand-joined entries with or without spaces', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [
            item('skills:1', { bullets: ['C++&Git and Go'] }),
          ]),
          section('projects', [
            item('projects:1', {
              bullets: ['Wrote Go services', 'Used Git daily'],
            }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('C++ is listed as a skill');
  });

  it('never splits the one-word skill "Android" on its inner letters', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Android'] })]),
          section('projects', [
            item('projects:1', { bullets: ['Shipped an Android app'] }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(0);
  });

  it('strips a category prefix from each conjunction-split piece', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [
            item('skills:1', { bullets: ['Web and Mobile: React'] }),
          ]),
          section('projects', [
            item('projects:1', { bullets: ['Built the Web frontend'] }),
          ]),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain('React is listed as a skill');
  });
});

describe('evidence.unproven_skills — honest wording', () => {
  it('states exactly what was searched when repos exist', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Kubernetes'] })]),
          section('projects', [item('projects:1', { heading: 'Sample' })]),
          section('education', [item('education:1', { heading: 'B.Tech' })]),
        ],
        evidence: [repoRow(repo()), repoRow(repo({ name: 'other-repo' }))],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toBe(
      'Kubernetes is listed as a skill but not found in any project or education item, nor in the 2 GitHub repos checked.',
    );
  });

  it('says anywhere outside the skills section when no other section exists', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Kubernetes'] })]),
        ],
        evidence: [repoRow(repo())],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toBe(
      'Kubernetes is listed as a skill but not found anywhere outside the skills section, nor in the 1 GitHub repo checked.',
    );
  });
});

describe('evidence.strong_repos_missing', () => {
  it('9 stars with no commit count is below the bar', () => {
    expect(
      checkEvidence(input({ evidence: [repoRow(repo({ stars: 9 }))] })),
    ).toEqual([]);
  });

  it('10 stars qualifies as major with no line to quote', () => {
    const findings = checkEvidence(
      input({ evidence: [repoRow(repo({ stars: 10 }))] }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'evidence.strong_repos_missing',
      category: 'evidence',
      severity: 'major',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toBe(
      'The GitHub repository sample-repo has 10 stars but no resume item or link mentions it.',
    );
    expect(findings[0].fixDirection).toContain('link');
  });

  it('commitCount 99 with low stars is below the bar', () => {
    expect(
      checkEvidence(
        input({ evidence: [repoRow(repo({ stars: 1, commitCount: 99 }))] }),
      ),
    ).toEqual([]);
  });

  it('commitCount 100 qualifies even at zero stars', () => {
    const findings = checkEvidence(
      input({ evidence: [repoRow(repo({ stars: 0, commitCount: 100 }))] }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toBe(
      'The GitHub repository sample-repo has 0 stars and 100 commits but no resume item or link mentions it.',
    );
  });

  it('forks and archived repos never qualify', () => {
    expect(
      checkEvidence(
        input({
          evidence: [
            repoRow(repo({ isFork: true, stars: 500 })),
            repoRow(repo({ isArchived: true, commitCount: 500 })),
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('a repo named in an item text is present, not reported', () => {
    expect(
      checkEvidence(
        input({
          sections: [
            section('projects', [
              item('projects:1', { heading: 'Big Project' }),
            ]),
          ],
          evidence: [repoRow(repo({ name: 'big-project', stars: 50 }))],
        }),
      ),
    ).toEqual([]);
  });

  it('a repo a link annotation points at is present, not reported', () => {
    expect(
      checkEvidence(
        input({
          links: [
            {
              url: 'https://github.com/sample-user/big-project',
              text: 'GitHub',
              page: 1,
            },
          ],
          evidence: [repoRow(repo({ name: 'big-project', stars: 50 }))],
        }),
      ),
    ).toEqual([]);
  });

  it('reports at most three, strongest first', () => {
    const findings = checkEvidence(
      input({
        evidence: [
          repoRow(repo({ name: 'r-50', stars: 50 })),
          repoRow(repo({ name: 'r-40', stars: 40 })),
          repoRow(repo({ name: 'r-30', stars: 30 })),
          repoRow(repo({ name: 'r-20', stars: 20 })),
          repoRow(repo({ name: 'r-10', stars: 10 })),
        ],
      }),
    );
    expect(findings).toHaveLength(3);
    expect(findings.map((f) => f.neutralReason)).toEqual([
      'The GitHub repository r-50 has 50 stars but no resume item or link mentions it.',
      'The GitHub repository r-40 has 40 stars but no resume item or link mentions it.',
      'The GitHub repository r-30 has 30 stars but no resume item or link mentions it.',
    ]);
  });

  it('ranks equal stars by commit count desc, then name asc', () => {
    const findings = checkEvidence(
      input({
        evidence: [
          repoRow(repo({ name: 'b-repo', stars: 30, commitCount: 100 })),
          repoRow(repo({ name: 'a-repo', stars: 30, commitCount: 250 })),
          repoRow(repo({ name: 'c-repo', stars: 30, commitCount: 250 })),
        ],
      }),
    );
    expect(findings.map((f) => f.neutralReason)).toEqual([
      'The GitHub repository a-repo has 30 stars and 250 commits but no resume item or link mentions it.',
      'The GitHub repository c-repo has 30 stars and 250 commits but no resume item or link mentions it.',
      'The GitHub repository b-repo has 30 stars and 100 commits but no resume item or link mentions it.',
    ]);
  });
});

describe('evidence.repo_no_readme', () => {
  it('fires for an annotation whose row says hasReadme is false', () => {
    const findings = checkEvidence(
      input({
        links: [
          {
            url: 'https://github.com/sample-user/no-readme',
            text: 'github.com/sample-user/no-readme',
            page: 1,
          },
        ],
        evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'evidence.repo_no_readme',
      category: 'evidence',
      severity: 'minor',
      // The line holds a URL, so it is never quoted.
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toBe(
      'The resume links to the GitHub repository no-readme, which does not have a README.',
    );
    expect(findings[0].fixDirection).toContain('README');
  });

  it('hasReadme null means could-not-be-checked, never a finding', () => {
    expect(
      checkEvidence(
        input({
          links: [
            {
              url: 'https://github.com/sample-user/no-readme',
              text: 'GitHub',
              page: 1,
            },
          ],
          evidence: [repoRow(repo({ name: 'no-readme', hasReadme: null }))],
        }),
      ),
    ).toEqual([]);
  });

  it('a dead repo link with no matching row produces nothing', () => {
    expect(
      checkEvidence(
        input({
          links: [
            {
              url: 'https://github.com/other-user/other-repo',
              text: 'GitHub',
              page: 1,
            },
          ],
          evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
        }),
      ),
    ).toEqual([]);
  });

  it('pins the item that prints the link without quoting the URL', () => {
    const bullet = 'Code lives at github.com/sample-user/no-readme).';
    const findings = checkEvidence(
      input({
        sections: [
          section('projects', [item('projects:1', { bullets: [bullet] })]),
        ],
        evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBeNull();
    expect(findings[0].itemRef).toBe('projects:1');
  });

  it('reports once with the item quote when the link is both annotated and printed', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('projects', [
            item('projects:1', {
              bullets: ['See github.com/sample-user/no-readme'],
            }),
          ]),
        ],
        links: [
          {
            url: 'https://github.com/sample-user/no-readme',
            text: 'Project code',
            page: 1,
          },
        ],
        evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBeNull();
    expect(findings[0].itemRef).toBe('projects:1');
  });

  it('an annotation whose line was not captured quotes null, never a synthesized line', () => {
    const findings = checkEvidence(
      input({
        links: [
          {
            url: 'https://github.com/sample-user/no-readme',
            text: null,
            page: 1,
          },
        ],
        evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].quote).toBeNull();
    expect(findings[0].itemRef).toBeNull();
  });

  it('tolerates a trailing slash in the annotation URL but not a deeper path', () => {
    expect(
      checkEvidence(
        input({
          links: [
            {
              url: 'https://github.com/sample-user/no-readme/',
              text: 'GitHub',
              page: 1,
            },
          ],
          evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
        }),
      ),
    ).toHaveLength(1);
    expect(
      checkEvidence(
        input({
          links: [
            {
              url: 'https://github.com/sample-user/no-readme/issues',
              text: 'GitHub',
              page: 1,
            },
          ],
          evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
        }),
      ),
    ).toEqual([]);
  });

  it('ignores non-GitHub links', () => {
    expect(
      checkEvidence(
        input({
          links: [
            {
              url: 'https://gitlab.com/sample-user/no-readme',
              text: 'GitLab',
              page: 1,
            },
            {
              url: 'https://leetcode.com/u/sample-user',
              text: 'LeetCode',
              page: 1,
            },
          ],
          evidence: [repoRow(repo({ name: 'no-readme', hasReadme: false }))],
        }),
      ),
    ).toEqual([]);
  });
});

describe('ignored rows and validation', () => {
  it('LeetCode, Codeforces, fetch_error and user rows are not evidence', () => {
    const ignored: EvidenceItem[] = [
      {
        id: 'lc-1',
        source: 'leetcode',
        kind: 'profile',
        data: {
          username: 'sample-user',
          ranking: 1,
          reputation: 2,
          solvedTotal: 300,
          solvedEasy: 100,
          solvedMedium: 150,
          solvedHard: 50,
        },
        fetchedAt: '2026-12-22T00:00:00.000Z',
      },
      {
        id: 'cf-1',
        source: 'codeforces',
        kind: 'profile',
        data: {
          handle: 'sample-user',
          rating: 1500,
          maxRating: 1600,
          rank: 'specialist',
          maxRank: 'specialist',
          solved: 42,
          solvedCapped: false,
          lastOnline: null,
          registered: null,
        },
        fetchedAt: '2026-12-22T00:00:00.000Z',
      },
      {
        id: 'fe-1',
        source: 'github',
        kind: 'fetch_error',
        data: {
          source: 'github',
          target: 'sample-user',
          message: 'could not be checked',
        },
        fetchedAt: '2026-12-22T00:00:00.000Z',
      },
      {
        id: 'gh-user-1',
        source: 'github',
        kind: 'user',
        data: {
          type: 'User',
          login: 'sample-user',
          name: 'Sample User',
          bio: 'Python developer',
          publicRepos: 3,
          followers: 5,
          createdAt: '2020-01-01T00:00:00.000Z',
          htmlUrl: 'https://github.com/sample-user',
        },
        fetchedAt: '2026-12-22T00:00:00.000Z',
      },
    ];
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Python'] })]),
        ],
        evidence: ignored,
      }),
    );
    // The user row's bio says "Python developer" — still not proof.
    expect(findings).toHaveLength(1);
    expect(findings[0].neutralReason).toContain(
      'no GitHub evidence was available',
    );
  });

  it('a repo row that no longer validates is skipped, never thrown on', () => {
    const findings = checkEvidence(
      input({
        evidence: [
          {
            id: 'bad-1',
            source: 'github',
            kind: 'repo',
            data: { nope: true },
            fetchedAt: '2026-12-22T00:00:00.000Z',
          },
          repoRow(repo({ stars: 25 })),
        ],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].check).toBe('evidence.strong_repos_missing');
  });
});

describe('clean and degenerate inputs', () => {
  it('returns [] for the empty input', () => {
    expect(checkEvidence(input())).toEqual([]);
  });

  it('returns [] for a clean input with content and evidence', () => {
    const findings = checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: ['Python'] })]),
          section('projects', [
            item('projects:1', {
              heading: 'Sample project',
              bullets: ['Built with Python'],
            }),
          ]),
        ],
        links: [
          {
            url: 'https://github.com/sample-user/sample-repo',
            text: 'GitHub',
            page: 1,
          },
        ],
        evidence: [repoRow(repo({ stars: 5, hasReadme: true }))],
      }),
    );
    expect(findings).toEqual([]);
  });

  it('the same input gives the same findings in the same order', () => {
    const mixed = input({
      sections: [
        section('skills', [item('skills:1', { bullets: ['Kubernetes'] })]),
        section('projects', [
          item('projects:1', {
            bullets: ['Code at github.com/sample-user/no-readme'],
          }),
        ]),
      ],
      links: [
        {
          url: 'https://github.com/sample-user/ghost',
          text: 'ghost repo',
          page: 1,
        },
      ],
      evidence: [
        repoRow(repo({ stars: 40 })),
        repoRow(repo({ name: 'no-readme', hasReadme: false })),
        repoRow(repo({ name: 'ghost', stars: 60 })),
      ],
    });
    const first = checkEvidence(mixed);
    const second = checkEvidence(mixed);
    expect(first).toEqual(second);
    expect(first.map((f) => f.check)).toEqual([
      'evidence.unproven_skills',
      'evidence.strong_repos_missing',
      'evidence.repo_no_readme',
    ]);
  });
});

describe('thresholds', () => {
  it('exposes the documented constants', () => {
    expect(SHORT_TOKEN_MAX_CHARS).toBe(3);
    expect(MAX_SKILL_TOKEN_WORDS).toBe(4);
    expect(STRONG_REPO_MIN_STARS).toBe(10);
    expect(STRONG_REPO_MIN_COMMITS).toBe(100);
    expect(MAX_STRONG_REPO_FINDINGS).toBe(3);
  });
});

describe('skills parsing regressions', () => {
  const reasons = (bullet: string, proof: string[] = []) =>
    checkEvidence(
      input({
        sections: [
          section('skills', [item('skills:1', { bullets: [bullet] })]),
          section('projects', [item('projects:1', { bullets: proof })]),
        ],
      }),
    ).map((f) => f.neutralReason);
  const named = (bullet: string, proof: string[] = []) =>
    (reasons(bullet, proof)[0] ?? '').split(/ (?:is|are) listed/)[0];

  it.each([
    ['Programming Languages: Python, Java', 'Python and Java'],
    ['Frameworks & Libraries: React', 'React'],
    ['Tools, Frameworks and Libraries: React', 'Tools and React'],
    ['AWS (EC2, S3)', 'AWS, EC2 and S3'],
    ['Python (basic), React (familiar), Go (2 years)', 'Python, React and Go'],
    ['Databases (MongoDB)', 'MongoDB'],
  ])('%s', (bullet, expected) => {
    // "Tools" alone is a category word and is dropped too.
    expect(named(bullet)).toBe(expected.replace('Tools and ', ''));
  });

  it('proving either an acronym or its long form covers both', () => {
    expect(reasons('Amazon Web Services (AWS)', ['Deployed on AWS'])).toEqual(
      [],
    );
  });

  it('never reports placeholders or pieces of a URL', () => {
    expect(
      reasons('[LINK], [EMAIL], [PHONE], [NAME], github.com/sample-user'),
    ).toEqual([]);
  });
});

describe('repo wording carries no contact details', () => {
  const run = (name: string, text: string | null = 'GitHub') =>
    checkEvidence(
      input({
        links: [{ url: `https://github.com/jd/${name}`, text, page: 1 }],
        evidence: [
          repoRow(repo({ owner: 'jd', name, stars: 20, hasReadme: false })),
        ],
      }),
    );

  it.each(['jd.github.io', 'portfolio.dev', 'jd', 'app-9876543210'])(
    '%s',
    (name) => {
      // No link for the strong-repo search, so both repo checks fire.
      const findings = [
        ...run(name),
        ...checkEvidence(
          input({
            evidence: [repoRow(repo({ owner: 'jd', name, stars: 20 }))],
          }),
        ),
      ];
      expect(findings.length).toBeGreaterThanOrEqual(2);
      for (const f of findings) {
        expect(
          scanForContactDetails(`${f.neutralReason} ${f.fixDirection}`),
        ).toEqual({ urls: 0, emails: 0, phones: 0 });
        expect(f.neutralReason).not.toContain('jd/');
      }
    },
  );

  it('never quotes a contact header line', () => {
    for (const line of ['[NAME] | [EMAIL] | [LINK]', 'a@b.com | GitHub']) {
      expect(run('tool', line)[0].quote).toBeNull();
    }
    expect(run('tool', 'Project code')[0].quote).toBe('Project code');
  });
});
