import type {
  ParsedResume,
  ParseWarning,
  ProfileSection,
  ProfileSectionKind,
  ResumeProfile,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { CORE_SECTIONS } from '../../parse/inspect';
import {
  checkStructure,
  MISSING_KIND_SEVERITY,
  PAGE_COUNT_MAJOR,
  PAGE_COUNT_MINOR,
} from './structure';
import type { RuleCheckInput } from './types';

/** One synthetic page — the minimum a real parse ever has. */
function pages(count: number): ParsedResume['pages'] {
  return Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    lines: ['synthetic line'],
  }));
}

/** A section of the given kind with one empty synthetic item. */
function section(kind: ProfileSectionKind): ProfileSection {
  return {
    kind,
    title: `SYNTHETIC ${kind.toUpperCase()}`,
    items: [
      {
        id: `${kind}:1`,
        heading: 'Synthetic item',
        subheading: null,
        dates: null,
        bullets: [],
      },
    ],
  };
}

/** One text line carrying kind's raw-text signal — and nothing else. */
const SIGNAL_LINE: Readonly<Record<(typeof CORE_SECTIONS)[number], string>> = {
  education: 'EDUCATION B.Tech, Sample Institute',
  skills: 'SKILLS Python, React',
  projects: 'PROJECTS Resume Roaster',
  experience: 'EXPERIENCE Intern at Sample Corp',
};

/** A clean text: every core kind has its raw-text signal. */
const FULL_TEXT = CORE_SECTIONS.map((kind) => SIGNAL_LINE[kind]).join('\n');

const ALL_SECTIONS: ProfileSection[] = CORE_SECTIONS.map((kind) =>
  section(kind),
);

/** All sections except the given kind. */
function sectionsWithout(kind: ProfileSectionKind): ProfileSection[] {
  return ALL_SECTIONS.filter((s) => s.kind !== kind);
}

/** Text carrying every signal except the given kind's. */
function textWithout(kind: ProfileSectionKind): string {
  return CORE_SECTIONS.filter((k) => k !== kind)
    .map((k) => SIGNAL_LINE[k])
    .join('\n');
}

/** A RuleCheckInput that is clean except where overridden. */
function input(
  overrides: {
    pages?: ParsedResume['pages'];
    text?: string;
    sections?: ProfileSection[];
    warnings?: ParseWarning[];
  } = {},
): RuleCheckInput {
  const parse: ParsedResume = {
    pages: overrides.pages ?? pages(1),
    text: overrides.text ?? FULL_TEXT,
    links: [],
    warnings: [],
  };
  const profile: ResumeProfile = {
    sections: overrides.sections ?? ALL_SECTIONS,
    // Contact is deliberately null-and-empty: the checks must never
    // read it, and this input must not depend on it.
    contact: { name: null, email: null, phone: null, links: [] },
    warnings: overrides.warnings ?? [],
  };
  return { profile, parse };
}

describe('structure.page_count', () => {
  it('reports nothing for a one-page resume', () => {
    expect(checkStructure(input({ pages: pages(1) }))).toEqual([]);
  });

  it('flags two pages as minor', () => {
    const findings = checkStructure(input({ pages: pages(2) }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.page_count',
      category: 'formatting',
      severity: 'minor',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('2 pages');
    expect(findings[0].neutralReason).toContain('one page');
    expect(findings[0].fixDirection.length).toBeGreaterThan(0);
  });

  it('flags three pages as major', () => {
    const findings = checkStructure(input({ pages: pages(3) }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.page_count',
      category: 'formatting',
      severity: 'major',
    });
    expect(findings[0].neutralReason).toContain('3 pages');
  });

  it('stays major from four pages up', () => {
    const findings = checkStructure(input({ pages: pages(4) }));
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('major');
    expect(findings[0].neutralReason).toContain('4 pages');
  });
});

describe('structure.missing_sections — truly absent (no signal either)', () => {
  it('education: major missing information', () => {
    const findings = checkStructure(
      input({
        text: textWithout('education'),
        sections: sectionsWithout('education'),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.missing_sections',
      category: 'missing_information',
      severity: 'major',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('Education');
  });

  it('skills: major missing information', () => {
    const findings = checkStructure(
      input({
        text: textWithout('skills'),
        sections: sectionsWithout('skills'),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.missing_sections',
      category: 'missing_information',
      severity: 'major',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('Skills');
  });

  it('projects: major missing information', () => {
    const findings = checkStructure(
      input({
        text: textWithout('projects'),
        sections: sectionsWithout('projects'),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.missing_sections',
      category: 'missing_information',
      severity: 'major',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('Projects');
  });

  it('experience: minor — the fresher rule', () => {
    const findings = checkStructure(
      input({
        text: textWithout('experience'),
        sections: sectionsWithout('experience'),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.missing_sections',
      category: 'missing_information',
      severity: 'minor',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('Experience');
    expect(findings[0].fixDirection).toContain('Experience');
  });
});

describe('structure.missing_sections — present in text but not recognized', () => {
  it('education: minor formatting note pointing at the heading', () => {
    const findings = checkStructure(
      input({ sections: sectionsWithout('education') }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.missing_sections',
      category: 'formatting',
      severity: 'minor',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('Education');
    expect(findings[0].fixDirection).toContain('"Education"');
  });

  it('skills: minor formatting note pointing at the heading', () => {
    const findings = checkStructure(
      input({ sections: sectionsWithout('skills') }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('minor');
    expect(findings[0].neutralReason).toContain('Skills');
    expect(findings[0].fixDirection).toContain('"Skills"');
  });

  it('projects: minor formatting note pointing at the heading', () => {
    const findings = checkStructure(
      input({ sections: sectionsWithout('projects') }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('minor');
    expect(findings[0].neutralReason).toContain('Projects');
    expect(findings[0].fixDirection).toContain('"Projects"');
  });

  it('experience: minor formatting note pointing at the heading', () => {
    const findings = checkStructure(
      input({ sections: sectionsWithout('experience') }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('minor');
    expect(findings[0].neutralReason).toContain('Experience');
    expect(findings[0].fixDirection).toContain('"Experience"');
  });

  it('reports all four missing kinds in the fixed order with the fresher severities', () => {
    const findings = checkStructure(
      input({
        sections: [],
        text: 'Sample Student\nNo recognizable section wording anywhere',
      }),
    );
    expect(findings.map((f) => f.check)).toEqual(
      Array.from({ length: 4 }, () => 'structure.missing_sections'),
    );
    expect(findings.map((f) => f.severity)).toEqual([
      'major',
      'major',
      'major',
      'minor',
    ]);
    expect(findings.map((f) => f.category)).toEqual(
      Array.from({ length: 4 }, () => 'missing_information'),
    );
    expect(findings.map((f) => f.neutralReason)).toEqual([
      'No Education section was found in the resume.',
      'No Skills section was found in the resume.',
      'No Projects section was found in the resume.',
      'No Experience section was found in the resume.',
    ]);
  });
});

describe('MISSING_KIND_SEVERITY (the fresher rule)', () => {
  it('weighs education, skills and projects major; experience minor', () => {
    expect(MISSING_KIND_SEVERITY.education).toBe('major');
    expect(MISSING_KIND_SEVERITY.skills).toBe('major');
    expect(MISSING_KIND_SEVERITY.projects).toBe('major');
    expect(MISSING_KIND_SEVERITY.experience).toBe('minor');
  });
});

describe('structure.parse_health', () => {
  it('converts scrambled_order into a major formatting finding', () => {
    const findings = checkStructure(
      input({
        warnings: [{ kind: 'scrambled_order', message: 'synthetic' }],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.parse_health',
      category: 'formatting',
      severity: 'major',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('internal text order');
    expect(findings[0].fixDirection).toContain('single-column');
  });

  it('converts odd_characters into a minor formatting finding', () => {
    const findings = checkStructure(
      input({ warnings: [{ kind: 'odd_characters', message: 'synthetic' }] }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'structure.parse_health',
      category: 'formatting',
      severity: 'minor',
      quote: null,
      itemRef: null,
    });
    expect(findings[0].neutralReason).toContain('odd');
  });

  it('does NOT convert a missing_sections warning — the profile check owns that fact', () => {
    const findings = checkStructure(
      input({
        warnings: [
          {
            kind: 'missing_sections',
            message: 'No section was found for: experience.',
          },
        ],
      }),
    );
    expect(findings).toEqual([]);
  });

  it('ignores warning kinds it does not know', () => {
    // The schema has no such kind today; the check must stay silent on
    // whatever it does not recognize rather than throw.
    const future = {
      kind: 'future_kind',
      message: 'synthetic',
    } as unknown as ParseWarning;
    expect(checkStructure(input({ warnings: [future] }))).toEqual([]);
  });

  it('converts each warning once, in stored order', () => {
    const findings = checkStructure(
      input({
        warnings: [
          { kind: 'odd_characters', message: 'synthetic' },
          { kind: 'scrambled_order', message: 'synthetic' },
        ],
      }),
    );
    expect(findings).toHaveLength(2);
    expect(findings[0].severity).toBe('minor');
    expect(findings[1].severity).toBe('major');
  });
});

describe('clean and degenerate inputs', () => {
  it('returns [] for a fully clean one-page resume', () => {
    expect(checkStructure(input())).toEqual([]);
  });

  it('never throws on a fully degenerate input', () => {
    // No sections, no warnings, one page, empty text. The missing-section
    // check still reports what the input honestly shows — all four core
    // kinds are absent from both the profile and the text — rather than
    // silently pretending the resume is fine.
    const findings = checkStructure(
      input({ sections: [], text: '', warnings: [] }),
    );
    expect(findings).toHaveLength(4);
    expect(findings.map((f) => f.severity)).toEqual([
      'major',
      'major',
      'major',
      'minor',
    ]);
  });

  it('handles a zero-page parse without throwing', () => {
    // A validated parse always has >= 1 page (ParsedResumeSchema); this
    // only proves the check degrades safely.
    expect(checkStructure(input({ pages: [] }))).toEqual([]);
  });
});

describe('thresholds', () => {
  it('exposes the documented constants', () => {
    expect(PAGE_COUNT_MINOR).toBe(2);
    expect(PAGE_COUNT_MAJOR).toBe(3);
  });
});
