import type {
  FindingCategory,
  FindingSeverity,
  ProfileItem,
  ProfileSection,
  ProfileSectionKind,
  RoastFinding,
  RoastRatings,
  RoastReportInput,
  SectionFindings,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { buildRoastReport, ROAST_PER_SECTION_CAP } from './report';

/**
 * The P2.4 report stage, pure and deterministic: every pinned rule of
 * the spec gets one test — quote existence per rendered line, section
 * resolution through the `education:1` id collision, the duplicate
 * merge, the per-section cap, the top 3, code-computed ratings, the
 * output shape, and the loud/readonly/deterministic contract. All
 * strings are synthetic; nothing here is real resume data, and no
 * finding text is ever logged.
 */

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

function section(
  kind: ProfileSectionKind,
  title: string,
  items: ProfileItem[],
): ProfileSection {
  return { kind, title, items };
}

function finding(overrides: Partial<RoastFinding> = {}): RoastFinding {
  return {
    check: 'test.synthetic_check',
    category: 'content',
    severity: 'minor',
    quote: null,
    itemRef: null,
    neutralReason: 'Synthetic neutral reason for tests.',
    fixDirection: 'Synthetic fix direction for tests.',
    ...overrides,
  };
}

function pair(sectionIndex: number, findings: RoastFinding[]): SectionFindings {
  return { sectionIndex, findings };
}

function input(
  sections: ProfileSection[],
  codeFindings: RoastFinding[] = [],
  sectionFindings: SectionFindings[] = [],
): RoastReportInput {
  return { sections, codeFindings, sectionFindings };
}

/**
 * The section every quote test renders against. Its exact rendered
 * lines: 'PROJECTS', '', 'Synthetic App', '2025', 'Built a thing with
 * a number 3.', 'Wrote tests for it.', '', 'Other Synthetic App',
 * '2024', 'Did another synthetic thing.'
 */
function projectsSection(): ProfileSection {
  return section('projects', 'PROJECTS', [
    item('projects:1', {
      heading: 'Synthetic App',
      dates: '2025',
      bullets: ['Built a thing with a number 3.', 'Wrote tests for it.'],
    }),
    item('projects:2', {
      heading: 'Other Synthetic App',
      dates: '2024',
      bullets: ['Did another synthetic thing.'],
    }),
  ]);
}

const STRONG_ALL: RoastRatings = {
  impact: 'strong',
  clarity: 'strong',
  relevance: 'strong',
  structure: 'strong',
};

/** Two same-kind sections that BOTH hold an `education:1` item. */
function twoEducationSections(): ProfileSection[] {
  return [
    section('education', 'EDUCATION', [
      item('education:1', {
        heading: 'Alpha Synthetic School',
        dates: '2020 - 2024',
      }),
    ]),
    section('education', 'EDUCATION', [
      item('education:1', {
        heading: 'Beta Synthetic School',
        dates: '2021 - 2025',
      }),
    ]),
  ];
}

describe('stage 1 — quote existence (sectionFindings only)', () => {
  it('keeps a quote that is an exact rendered line', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [],
        [
          pair(0, [
            finding({
              check: 'analysis.projects',
              quote: 'Built a thing with a number 3.',
              itemRef: 'projects:1',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].quote).toBe('Built a thing with a number 3.');
    expect(report.stats.droppedQuotes).toBe(0);
  });

  it('keeps a quote with different internal whitespace, verbatim', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [],
        [pair(0, [finding({ quote: 'Built a   thing  with a number\t3.' })])],
      ),
    );
    expect(report.findings).toHaveLength(1);
    // The survivor keeps its ORIGINAL, unnormalized quote text.
    expect(report.findings[0].quote).toBe('Built a   thing  with a number\t3.');
    expect(report.stats.droppedQuotes).toBe(0);
  });

  it('drops an invented quote and counts it', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [],
        [
          pair(0, [
            finding({ quote: 'This line appears nowhere in the resume.' }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(0);
    expect(report.topFindings).toHaveLength(0);
    expect(report.stats.droppedQuotes).toBe(1);
  });

  it('drops a quote spanning two rendered lines', () => {
    // 'Synthetic App' and '2025' are two separate rendered lines; the
    // existence check is per line, so a quote gluing them together
    // fails even though every word exists.
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [],
        [pair(0, [finding({ quote: 'Synthetic App 2025' })])],
      ),
    );
    expect(report.findings).toHaveLength(0);
    expect(report.stats.droppedQuotes).toBe(1);
  });

  it('drops a whitespace-only quote', () => {
    const report = buildRoastReport(
      input([projectsSection()], [], [pair(0, [finding({ quote: ' \t ' })])]),
    );
    expect(report.findings).toHaveLength(0);
    expect(report.stats.droppedQuotes).toBe(1);
  });

  it('drops a null-quote section finding — nothing pins it to a line', () => {
    const report = buildRoastReport(
      input([projectsSection()], [], [pair(0, [finding({ quote: null })])]),
    );
    expect(report.findings).toHaveLength(0);
    expect(report.stats.droppedQuotes).toBe(1);
  });

  it('passes a code finding through untouched, whatever its quote', () => {
    // The trust-by-construction pin: code-check quotes are exact
    // substrings of stored fields or parsed lines by construction
    // (checks/types.ts house rule), so they are never re-checked here.
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            check: 'test.code_check',
            severity: 'major',
            quote: 'No section anywhere contains this text.',
            itemRef: 'projects:1',
          }),
        ],
      ),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].quote).toBe(
      'No section anywhere contains this text.',
    );
    expect(report.stats.droppedQuotes).toBe(0);
  });
});

describe('stage 2 — section resolution', () => {
  it('id+quote splits the education:1 collision across the two sections', () => {
    // Same itemRef, same category: they would MERGE if both resolved
    // to the same section. The id+quote rule lands them apart.
    const report = buildRoastReport(
      input(twoEducationSections(), [
        finding({
          itemRef: 'education:1',
          quote: 'Alpha Synthetic School',
          severity: 'major',
        }),
        finding({
          itemRef: 'education:1',
          quote: 'Beta Synthetic School',
          severity: 'major',
        }),
      ]),
    );
    expect(report.findings).toHaveLength(2);
    expect(report.stats.mergedDuplicates).toBe(0);
    expect(report.findings.map((f) => f.quote)).toEqual([
      'Alpha Synthetic School',
      'Beta Synthetic School',
    ]);
  });

  it('resolves id+quote to the exact section — the cap proves the home', () => {
    // Six code findings crowd section 0 (the cap keeps five); the
    // `education:1`+Beta-quote finding homes into section 1 and is
    // never capped. Under id-only resolution all seven would crowd
    // section 0 and the Beta finding could be capped away.
    const alphaLines = [
      'Alpha Line One',
      'Alpha Line Two',
      'Alpha Line Three',
      'Alpha Line Four',
      'Alpha Line Five',
      'Alpha Line Six',
    ];
    const eduA = section(
      'education',
      'EDUCATION',
      alphaLines.map((heading, i) => item(`education:${i + 1}`, { heading })),
    );
    const eduB = section('education', 'EDUCATION', [
      item('education:1', { heading: 'Beta Synthetic School' }),
    ]);
    const codeFindings = [
      ...alphaLines.map((heading, i) =>
        finding({ itemRef: `education:${i + 1}`, quote: heading }),
      ),
      finding({ itemRef: 'education:1', quote: 'Beta Synthetic School' }),
    ];
    const report = buildRoastReport(input([eduA, eduB], codeFindings));
    expect(report.findings).toHaveLength(6); // five capped-in + Beta
    expect(report.stats.cappedFindings).toBe(1);
    expect(report.findings.map((f) => f.quote)).toContain(
      'Beta Synthetic School',
    );
    expect(report.findings.map((f) => f.quote)).not.toContain('Alpha Line Six');
  });

  it('falls back to the FIRST section holding the id when the quote is null', () => {
    // The id-only code finding resolves to section 0, so it merges
    // with the section-0 analysis finding on the same item+category —
    // a section-1 resolution would have kept both findings apart.
    const report = buildRoastReport(
      input(
        twoEducationSections(),
        [
          finding({
            itemRef: 'education:1',
            quote: null,
            severity: 'minor',
            category: 'missing_information',
          }),
        ],
        [
          pair(0, [
            finding({
              check: 'analysis.education',
              itemRef: 'education:1',
              quote: 'Alpha Synthetic School',
              severity: 'major',
              category: 'missing_information',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.stats.mergedDuplicates).toBe(1);
    // The major survives the merge and keeps its own quote.
    expect(report.findings[0].severity).toBe('major');
    expect(report.findings[0].quote).toBe('Alpha Synthetic School');
  });

  it('resolves an unknown itemRef to global', () => {
    // Globals never merge, so two same-shape unknown-id findings both
    // ride through; a wrong section resolution would have merged them.
    const report = buildRoastReport(
      input(twoEducationSections(), [
        finding({ itemRef: 'ghost:9', quote: null, category: 'content' }),
        finding({ itemRef: 'ghost:9', quote: null, category: 'content' }),
      ]),
    );
    expect(report.findings).toHaveLength(2);
    expect(report.stats.mergedDuplicates).toBe(0);
  });
});

describe('stage 3 — duplicate merge', () => {
  it('the designed overlap: code major + LLM minor collapse to the major', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            check: 'test.code_check',
            category: 'content',
            severity: 'major',
            quote: 'Built a thing with a number 3.',
            itemRef: 'projects:1',
          }),
        ],
        [
          pair(0, [
            finding({
              check: 'analysis.projects',
              category: 'content',
              severity: 'minor',
              quote: 'Built a thing with a number 3.',
              itemRef: 'projects:1',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.stats.mergedDuplicates).toBe(1);
    // The survivor is the code check's own finding, quote included.
    expect(report.findings[0]).toMatchObject({
      check: 'test.code_check',
      severity: 'major',
      quote: 'Built a thing with a number 3.',
    });
  });

  it('severity beats position: a later LLM major absorbs an earlier code minor', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            check: 'test.code_check',
            category: 'content',
            severity: 'minor',
            quote: 'Built a thing with a number 3.',
            itemRef: 'projects:1',
          }),
        ],
        [
          pair(0, [
            finding({
              check: 'analysis.projects',
              category: 'content',
              severity: 'major',
              quote: 'Built a thing with a number 3.',
              itemRef: 'projects:1',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.stats.mergedDuplicates).toBe(1);
    expect(report.findings[0]).toMatchObject({
      check: 'analysis.projects',
      severity: 'major',
    });
  });

  it('a same-severity tie keeps the earlier input (the code finding)', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            check: 'test.code_check',
            category: 'content',
            severity: 'minor',
            quote: 'Built a thing with a number 3.',
            itemRef: 'projects:1',
          }),
        ],
        [
          pair(0, [
            finding({
              check: 'analysis.projects',
              category: 'content',
              severity: 'minor',
              quote: 'Built a thing with a number 3.',
              itemRef: 'projects:1',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.stats.mergedDuplicates).toBe(1);
    expect(report.findings[0].check).toBe('test.code_check');
  });

  it('a missing fact merges across stages whatever line each quoted', () => {
    const of = (check: string, quote: string) =>
      finding({
        check,
        quote,
        category: 'missing_information',
        itemRef: 'projects:1',
      });
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [of('test.code_check', 'Built a thing with a number 3.')],
        [pair(0, [of('analysis.projects', 'Wrote tests for it.')])],
      ),
    );
    expect(report.findings).toHaveLength(1);
  });

  it('keeps both when only the categories differ', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            category: 'content',
            quote: 'Built a thing with a number 3.',
            itemRef: 'projects:1',
          }),
        ],
        [
          pair(0, [
            finding({
              category: 'errors',
              quote: 'Wrote tests for it.',
              itemRef: 'projects:1',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(2);
    expect(report.stats.mergedDuplicates).toBe(0);
  });

  it('keeps both when only the items differ', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            category: 'content',
            quote: 'Built a thing with a number 3.',
            itemRef: 'projects:1',
          }),
        ],
        [
          pair(0, [
            finding({
              category: 'content',
              quote: 'Did another synthetic thing.',
              itemRef: 'projects:2',
            }),
          ]),
        ],
      ),
    );
    expect(report.findings).toHaveLength(2);
    expect(report.stats.mergedDuplicates).toBe(0);
  });

  it('never merges two globals with the same category', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({ category: 'formatting', quote: null, itemRef: null }),
          finding({ category: 'formatting', quote: null, itemRef: null }),
        ],
      ),
    );
    expect(report.findings).toHaveLength(2);
    expect(report.stats.mergedDuplicates).toBe(0);
  });

  it('the education:1 collision does not merge across the two sections', () => {
    // Same itemRef, same category, DIFFERENT resolved sections — the
    // merge key carries the section, so the collision stays apart.
    const report = buildRoastReport(
      input(
        [
          section('education', 'EDUCATION', [
            item('education:1', { heading: 'Alpha Synthetic School' }),
          ]),
          section('education', 'EDUCATION', [
            item('education:1', { heading: 'Beta Synthetic School' }),
          ]),
        ],
        [
          finding({
            itemRef: 'education:1',
            quote: 'Alpha Synthetic School',
            category: 'content',
          }),
          finding({
            itemRef: 'education:1',
            quote: 'Beta Synthetic School',
            category: 'content',
          }),
        ],
      ),
    );
    expect(report.findings).toHaveLength(2);
    expect(report.stats.mergedDuplicates).toBe(0);
  });
});

describe('stage 4 — per-section cap', () => {
  it('caps a section at the 5 most severe, ties stable, and counts the drop', () => {
    const severities: FindingSeverity[] = [
      'minor',
      'major',
      'minor',
      'minor',
      'minor',
      'minor',
    ];
    const findings = severities.map((severity, i) =>
      finding({
        itemRef: `synthetic:${i + 1}`,
        quote: 'Built a thing with a number 3.',
        severity,
      }),
    );
    const report = buildRoastReport(
      input([projectsSection()], [], [pair(0, findings)]),
    );
    expect(ROAST_PER_SECTION_CAP).toBe(5);
    expect(report.findings).toHaveLength(ROAST_PER_SECTION_CAP);
    expect(report.stats.cappedFindings).toBe(1);
    // The cap removes entries without reordering: canonical input
    // order survives, and the 6th (a minor) is the one capped away.
    expect(report.findings.map((f) => f.itemRef)).toEqual([
      'synthetic:1',
      'synthetic:2',
      'synthetic:3',
      'synthetic:4',
      'synthetic:5',
    ]);
    // The major still leads the top list.
    expect(report.topFindings[0].itemRef).toBe('synthetic:2');
  });

  it('a critical survives while minor findings are capped away', () => {
    const findings = [
      finding({
        itemRef: 'synthetic:crit',
        severity: 'critical',
        quote: 'Built a thing with a number 3.',
      }),
      ...Array.from({ length: 7 }, (_, i) =>
        finding({
          itemRef: `synthetic:m${i + 1}`,
          severity: 'minor',
          quote: 'Wrote tests for it.',
        }),
      ),
    ];
    const report = buildRoastReport(
      input([projectsSection()], [], [pair(0, findings)]),
    );
    expect(report.stats.cappedFindings).toBe(3);
    expect(report.findings).toHaveLength(5);
    expect(report.findings.map((f) => f.itemRef)).toContain('synthetic:crit');
    expect(report.topFindings[0].severity).toBe('critical');
  });

  it('never caps global findings', () => {
    const codeFindings = Array.from({ length: 7 }, () =>
      finding({ category: 'formatting', quote: null, itemRef: null }),
    );
    const report = buildRoastReport(input([projectsSection()], codeFindings));
    expect(report.findings).toHaveLength(7);
    expect(report.stats.cappedFindings).toBe(0);
  });

  it('caps each section independently', () => {
    const six = (prefix: string) =>
      Array.from({ length: 6 }, (_, i) =>
        finding({
          itemRef: `${prefix}:${i + 1}`,
          quote: 'Built a thing with a number 3.',
        }),
      );
    const report = buildRoastReport(
      input(
        [projectsSection(), projectsSection()],
        [],
        [pair(0, six('a')), pair(1, six('b'))],
      ),
    );
    expect(report.stats.cappedFindings).toBe(2);
    expect(report.findings).toHaveLength(10);
  });
});

describe('stage 5 — topFindings', () => {
  it('picks at most the 3 most severe, most severe first, ties stable', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({ check: 'test.code_a', severity: 'minor', quote: null }),
          finding({ check: 'test.code_b', severity: 'critical', quote: null }),
          finding({ check: 'test.code_c', severity: 'major', quote: null }),
          finding({ check: 'test.code_d', severity: 'major', quote: null }),
          finding({ check: 'test.code_e', severity: 'minor', quote: null }),
        ],
      ),
    );
    expect(report.topFindings.map((f) => f.check)).toEqual([
      'test.code_b', // critical
      'test.code_c', // major, earlier in canonical order
      'test.code_d', // major, later in canonical order
    ]);
    // While `findings` stays in canonical input order, unsorted.
    expect(report.findings.map((f) => f.check)).toEqual([
      'test.code_a',
      'test.code_b',
      'test.code_c',
      'test.code_d',
      'test.code_e',
    ]);
  });

  it('returns fewer than three when fewer exist', () => {
    const report = buildRoastReport(
      input([projectsSection()], [finding({ severity: 'major' })]),
    );
    expect(report.topFindings).toHaveLength(1);
  });

  it('returns an empty top list for a clean resume', () => {
    const report = buildRoastReport(input([projectsSection()]));
    expect(report.topFindings).toEqual([]);
  });
});

describe('stage 6 — ratings computed from the final findings', () => {
  it('a clean input is all Strong', () => {
    const report = buildRoastReport(input([projectsSection()]));
    expect(report.ratings).toEqual(STRONG_ALL);
  });

  it('minor findings rate their fed dimensions OK, the unfed ones Strong', () => {
    const cases: Array<{
      category: FindingCategory;
      expected: RoastRatings;
    }> = [
      {
        category: 'content', // feeds BOTH impact and clarity
        expected: {
          impact: 'ok',
          clarity: 'ok',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'evidence',
        expected: {
          impact: 'ok',
          clarity: 'strong',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'errors',
        expected: {
          impact: 'strong',
          clarity: 'ok',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'unnecessary_content',
        expected: {
          impact: 'strong',
          clarity: 'strong',
          relevance: 'ok',
          structure: 'strong',
        },
      },
      {
        category: 'formatting',
        expected: {
          impact: 'strong',
          clarity: 'strong',
          relevance: 'strong',
          structure: 'ok',
        },
      },
      {
        category: 'missing_information',
        expected: {
          impact: 'strong',
          clarity: 'strong',
          relevance: 'strong',
          structure: 'ok',
        },
      },
    ];
    for (const { category, expected } of cases) {
      const report = buildRoastReport(
        input([projectsSection()], [finding({ category, severity: 'minor' })]),
      );
      expect(report.ratings).toEqual(expected);
    }
  });

  it('a major or critical finding weakens its fed dimensions only', () => {
    const cases: Array<{
      category: FindingCategory;
      severity: FindingSeverity;
      expected: RoastRatings;
    }> = [
      {
        category: 'content',
        severity: 'major',
        expected: {
          impact: 'weak',
          clarity: 'weak',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'content',
        severity: 'critical',
        expected: {
          impact: 'weak',
          clarity: 'weak',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'evidence',
        severity: 'major',
        expected: {
          impact: 'weak',
          clarity: 'strong',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'errors',
        severity: 'major',
        expected: {
          impact: 'strong',
          clarity: 'weak',
          relevance: 'strong',
          structure: 'strong',
        },
      },
      {
        category: 'unnecessary_content',
        severity: 'major',
        expected: {
          impact: 'strong',
          clarity: 'strong',
          relevance: 'weak',
          structure: 'strong',
        },
      },
      {
        category: 'formatting',
        severity: 'major',
        expected: {
          impact: 'strong',
          clarity: 'strong',
          relevance: 'strong',
          structure: 'weak',
        },
      },
      {
        category: 'missing_information',
        severity: 'major',
        expected: {
          impact: 'strong',
          clarity: 'strong',
          relevance: 'strong',
          structure: 'weak',
        },
      },
    ];
    for (const { category, severity, expected } of cases) {
      const report = buildRoastReport(
        input([projectsSection()], [finding({ category, severity })]),
      );
      expect(report.ratings).toEqual(expected);
    }
  });

  it('scores only the final findings: a dropped quote never weakens a rating', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [],
        [
          pair(0, [
            finding({
              category: 'content',
              severity: 'critical',
              quote: 'A line that was never rendered.',
            }),
          ]),
        ],
      ),
    );
    expect(report.stats.droppedQuotes).toBe(1);
    expect(report.ratings).toEqual(STRONG_ALL);
  });

  it('scores only the final findings: a capped-away finding never feeds a rating', () => {
    // Five content minors plus one unnecessary_content minor in ONE
    // section: the cap keeps the five earliest and drops the sixth, so
    // relevance stays Strong despite the capped-away finding.
    const findings = [
      ...Array.from({ length: 5 }, (_, i) =>
        finding({
          category: 'content',
          itemRef: `c:${i + 1}`,
          quote: 'Built a thing with a number 3.',
        }),
      ),
      finding({
        category: 'unnecessary_content',
        itemRef: 'u:1',
        quote: 'Wrote tests for it.',
      }),
    ];
    const report = buildRoastReport(
      input([projectsSection()], [], [pair(0, findings)]),
    );
    expect(report.stats.cappedFindings).toBe(1);
    expect(report.ratings).toEqual({
      impact: 'ok',
      clarity: 'ok',
      relevance: 'strong',
      structure: 'strong',
    });
  });
});

describe('stage 7 — output shape', () => {
  it('maps a structural null quote to the empty string', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({
            check: 'structure.page_count',
            category: 'formatting',
            severity: 'major',
            quote: null,
            itemRef: null,
          }),
        ],
      ),
    );
    expect(report.findings[0].quote).toBe('');
    expect(report.topFindings[0].quote).toBe('');
  });

  it('lists findings in canonical input order, never severity-sorted', () => {
    const report = buildRoastReport(
      input(
        [projectsSection()],
        [
          finding({ check: 'test.code_first', severity: 'minor', quote: null }),
          finding({
            check: 'test.code_second',
            severity: 'major',
            quote: null,
          }),
        ],
        [
          pair(0, [
            finding({
              check: 'analysis.projects',
              severity: 'critical',
              quote: 'Built a thing with a number 3.',
            }),
          ]),
        ],
      ),
    );
    // All codeFindings first, then the section findings — even though
    // the critical analysis finding outranks both.
    expect(report.findings.map((f) => f.check)).toEqual([
      'test.code_first',
      'test.code_second',
      'analysis.projects',
    ]);
  });

  it('counts the three drop reasons disjointly', () => {
    // One invented quote (dropped), one duplicate (merged), one
    // over-cap finding (capped): 8 in, 5 out, 3 accounted — each
    // dropped finding counted exactly once by its own stage.
    const findings = [
      finding({ itemRef: 'x:0', quote: 'A line that was never rendered.' }),
      finding({
        itemRef: 'x:1',
        quote: 'Built a thing with a number 3.',
        severity: 'minor',
      }),
      finding({
        itemRef: 'x:1',
        quote: 'Built a thing with a number 3.',
        severity: 'major',
      }),
      ...Array.from({ length: 5 }, (_, i) =>
        finding({
          itemRef: `x:${i + 2}`,
          quote: 'Did another synthetic thing.',
        }),
      ),
    ];
    const report = buildRoastReport(
      input([projectsSection()], [], [pair(0, findings)]),
    );
    expect(report.stats).toEqual({
      droppedQuotes: 1,
      mergedDuplicates: 1,
      cappedFindings: 1,
    });
    expect(report.findings).toHaveLength(5);
  });

  it('reports nothing when nothing is wrong', () => {
    const report = buildRoastReport(input([projectsSection()], [], []));
    expect(report).toEqual({
      ratings: STRONG_ALL,
      topFindings: [],
      findings: [],
      stats: { droppedQuotes: 0, mergedDuplicates: 0, cappedFindings: 0 },
    });
  });
});

describe('contract — loud failures, determinism, read-only input', () => {
  it('throws a RangeError on an out-of-range sectionIndex', () => {
    const call = () =>
      buildRoastReport(
        input(
          [projectsSection()],
          [],
          [pair(1, [finding({ quote: 'Built a thing with a number 3.' })])],
        ),
      );
    expect(call).toThrow(RangeError);
    expect(call).toThrow(/sectionIndex/);
  });

  it('throws a RangeError on a negative sectionIndex', () => {
    expect(() =>
      buildRoastReport(
        input(
          [projectsSection()],
          [],
          [pair(-1, [finding({ quote: 'Built a thing with a number 3.' })])],
        ),
      ),
    ).toThrow(RangeError);
  });

  it('is deterministic: the same input gives a deep-equal report', () => {
    const reportInput = input(
      [projectsSection(), projectsSection()],
      [
        finding({
          check: 'test.code_a',
          severity: 'major',
          quote: 'Built a thing with a number 3.',
          itemRef: 'projects:1',
        }),
        finding({ check: 'test.code_b', severity: 'minor', quote: null }),
      ],
      [
        pair(0, [
          finding({
            quote: 'Built a   thing with a number 3.',
            severity: 'critical',
          }),
          finding({ quote: 'Invented line for the test.' }),
          ...Array.from({ length: 6 }, (_, i) =>
            finding({
              itemRef: `k:${i}`,
              quote: 'Wrote tests for it.',
            }),
          ),
        ]),
        pair(1, [
          finding({
            quote: 'Did another synthetic thing.',
            severity: 'major',
          }),
        ]),
      ],
    );
    expect(buildRoastReport(reportInput)).toEqual(
      buildRoastReport(reportInput),
    );
  });

  it('never mutates its input', () => {
    const reportInput = input(
      [projectsSection()],
      [
        finding({ severity: 'critical', quote: null }),
        finding({ severity: 'minor', quote: null }),
      ],
      [
        pair(0, [
          finding({
            severity: 'major',
            quote: 'Built a thing with a number 3.',
          }),
          finding({
            severity: 'critical',
            quote: 'Invented line for the test.',
          }),
        ]),
      ],
    );
    const before = structuredClone(reportInput);
    buildRoastReport(reportInput);
    expect(reportInput).toEqual(before);
  });
});

describe('buildRoastReport — keyword gaps (P2.8b)', () => {
  it('scores Relevance, not Structure', () => {
    const report = buildRoastReport({
      sections: [],
      sectionFindings: [],
      codeFindings: [
        {
          check: 'jd.keyword_gaps',
          category: 'missing_information',
          severity: 'major',
          quote: null,
          itemRef: null,
          neutralReason: 'Docker was not found.',
          fixDirection: 'Add it only if you have used it.',
        },
      ],
    });
    expect(report.ratings).toMatchObject({
      relevance: 'weak',
      structure: 'strong',
    });
  });
});

describe('buildRoastReport — different lines are different problems', () => {
  const finding = (quote: string) => ({
    check: 'analysis.projects',
    category: 'content' as const,
    severity: 'minor' as const,
    quote,
    itemRef: 'projects:1',
    neutralReason: 'Vague.',
    fixDirection: 'Be specific.',
  });
  const sections = [
    {
      kind: 'projects' as const,
      title: 'PROJECTS',
      items: [
        {
          id: 'projects:1',
          heading: null,
          subheading: null,
          dates: null,
          bullets: ['Worked on things', 'Helped with stuff'],
        },
      ],
    },
  ];
  const run = (quotes: string[]) =>
    buildRoastReport({
      sections,
      codeFindings: [],
      sectionFindings: [{ sectionIndex: 0, findings: quotes.map(finding) }],
    });

  it('keeps two bullets of one item apart, merges overlapping quotes', () => {
    expect(
      run(['Worked on things', 'Helped with stuff']).findings,
    ).toHaveLength(2);
    expect(run(['Worked on things', 'on things']).findings).toHaveLength(1);
  });
});
