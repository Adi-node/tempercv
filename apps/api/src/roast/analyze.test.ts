import type { ProfileSection, SectionAnalysisOutput } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { loadPrompt, roastPromptKind } from '../llm/prompts';
import { RESUME_DATA_BEGIN, RESUME_DATA_END } from '../profile/extract';
import {
  analyzeAllSections,
  analyzeSection,
  findItemRef,
  renderSectionText,
  roastCheckId,
} from './analyze';

/**
 * The section-analysis engine with a fake LlmClient (the P1.5 test
 * convention): proves the rendered data message, the rubric loading,
 * the quote->item mapping and the finding shape. The live smoke run
 * proves the real queue + real LLM path.
 */

function makeSection(overrides: Partial<ProfileSection> = {}): ProfileSection {
  return {
    kind: 'projects',
    title: 'PROJECTS',
    items: [
      {
        id: 'projects:1',
        heading: 'Resume Roaster',
        subheading: null,
        dates: '2025',
        bullets: ['Parses resumes with position data.', 'Handles two columns.'],
      },
      {
        id: 'projects:2',
        heading: 'Study Tracker',
        subheading: 'Team of three',
        dates: null,
        bullets: [],
      },
    ],
    ...overrides,
  };
}

interface CapturedCall {
  kind: string;
  system: string;
  user: string;
  temperature?: number;
}

function fakeLlm(
  output: SectionAnalysisOutput,
): LlmClient & { calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  return {
    calls,
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      calls.push({
        kind: req.kind,
        system: req.system,
        user: req.user,
        temperature: req.temperature,
      });
      return output as unknown as T;
    },
  };
}

const ONE_FINDING: SectionAnalysisOutput = {
  findings: [
    {
      quote: 'Parses resumes with position data.',
      severity: 'major',
      category: 'content',
      reason: 'The bullet names no outcome.',
      fixDirection: 'Say what the parser achieved, with a number.',
    },
  ],
};

describe('renderSectionText', () => {
  it('renders every stored field verbatim with no decoration', () => {
    const text = renderSectionText(makeSection());
    expect(text).toBe(
      [
        'PROJECTS',
        '',
        'Resume Roaster',
        '2025',
        'Parses resumes with position data.',
        'Handles two columns.',
        '',
        'Study Tracker',
        'Team of three',
      ].join('\n'),
    );
  });

  it('never adds bullet dashes or labels — a verbatim quote equals a stored field', () => {
    const text = renderSectionText(makeSection());
    expect(text).not.toContain('- ');
    expect(text).not.toContain('Heading');
    expect(text).not.toContain('Bullet');
  });

  it('survives an empty section (title only) and null fields', () => {
    const bare: ProfileSection = {
      kind: 'awards',
      title: 'AWARDS',
      items: [],
    };
    expect(renderSectionText(bare)).toBe('AWARDS');
    const nulls = renderSectionText({
      kind: 'experience',
      title: 'EXPERIENCE',
      items: [
        {
          id: 'experience:1',
          heading: null,
          subheading: null,
          dates: null,
          bullets: ['One bullet.'],
        },
      ],
    });
    expect(nulls).toBe(['EXPERIENCE', '', 'One bullet.'].join('\n'));
  });
});

describe('findItemRef (the quote -> item mapping, done by code)', () => {
  it('maps an exact bullet quote onto its item id', () => {
    expect(
      findItemRef(makeSection(), 'Parses resumes with position data.'),
    ).toBe('projects:1');
  });

  it('maps a heading and a subheading quote onto their items', () => {
    expect(findItemRef(makeSection(), 'Study Tracker')).toBe('projects:2');
    expect(findItemRef(makeSection(), 'Team of three')).toBe('projects:2');
  });

  it('maps a partial-line quote onto the item whose field holds it', () => {
    expect(findItemRef(makeSection(), 'position data')).toBe('projects:1');
  });

  it('yields null for a quote no field holds — P2.4 drops it later', () => {
    expect(findItemRef(makeSection(), 'No such line exists.')).toBeNull();
  });
});

describe('analyzeSection', () => {
  it('loads the kind rubric, wraps the rendered section as data, maps the finding', async () => {
    const llm = fakeLlm(ONE_FINDING);
    const section = makeSection();

    const findings = await analyzeSection({ llm, log: () => {} }, section);

    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0];
    expect(call.kind).toBe('roast.projects');
    expect(call.system).toBe(loadPrompt(roastPromptKind('projects')));
    expect(call.temperature).toBe(0);
    // The data message: the section's own lines, inside the markers.
    expect(call.user.startsWith(`${RESUME_DATA_BEGIN}\n`)).toBe(true);
    expect(call.user.endsWith(`\n${RESUME_DATA_END}`)).toBe(true);
    expect(call.user).toContain('Resume Roaster');
    expect(call.user).toContain('Parses resumes with position data.');

    expect(findings).toEqual([
      {
        check: roastCheckId('projects'),
        category: 'content',
        severity: 'major',
        quote: 'Parses resumes with position data.',
        itemRef: 'projects:1',
        neutralReason: 'The bullet names no outcome.',
        fixDirection: 'Say what the parser achieved, with a number.',
      },
    ]);
  });

  it('returns [] for the honest clean-section answer', async () => {
    const llm = fakeLlm({ findings: [] });
    const findings = await analyzeSection(
      { llm, log: () => {} },
      makeSection(),
    );
    expect(findings).toEqual([]);
    expect(llm.calls).toHaveLength(1);
  });

  it('leaves itemRef null when the model quotes a line that does not exist', async () => {
    const llm = fakeLlm({
      findings: [
        {
          ...ONE_FINDING.findings[0],
          quote: 'A line the resume never had.',
        },
      ],
    });
    const findings = await analyzeSection(
      { llm, log: () => {} },
      makeSection(),
    );
    expect(findings[0].itemRef).toBeNull();
  });

  it('emits the per-kind check id the merge and eval group by', () => {
    expect(roastCheckId('skills')).toBe('analysis.skills');
    expect(roastCheckId('other')).toBe('analysis.other');
  });
});

describe('analyzeAllSections (one call per section, in parallel)', () => {
  it('fires one LLM call per section and keeps results aligned', async () => {
    const llm = fakeLlm(ONE_FINDING);
    const sections = [
      makeSection({ kind: 'education', title: 'EDUCATION' }),
      makeSection({ kind: 'skills', title: 'SKILLS' }),
      makeSection({ kind: 'projects', title: 'PROJECTS' }),
    ];

    const results = await analyzeAllSections({ llm, log: () => {} }, sections);

    expect(llm.calls).toHaveLength(3);
    expect(llm.calls.map((c) => c.kind)).toEqual([
      'roast.education',
      'roast.skills',
      'roast.projects',
    ]);
    expect(results.map((r) => r.section.kind)).toEqual([
      'education',
      'skills',
      'projects',
    ]);
    expect(results.every((r) => r.findings.length === 1)).toBe(true);
  });

  it('answers [] for an empty section list without any call', async () => {
    const llm = fakeLlm(ONE_FINDING);
    const results = await analyzeAllSections({ llm, log: () => {} }, []);
    expect(results).toEqual([]);
    expect(llm.calls).toHaveLength(0);
  });
});

describe('profileSectionLines (the P2.8 render lock)', () => {
  it('is exactly the non-blank line set the LLM sees — the UI highlights real lines', async () => {
    const { profileSectionLines } = await import('@tempercv/shared');
    const section: ProfileSection = {
      kind: 'experience',
      title: 'EXPERIENCE',
      items: [
        {
          id: 'experience:1',
          heading: 'Intern — Resume Roaster',
          subheading: null,
          dates: null,
          bullets: ['Built Resume Roaster, a tool that parses resumes'],
        },
        {
          id: 'experience:2',
          heading: 'Tutor',
          subheading: 'CS Department',
          dates: 'Jan 2024 – May 2024',
          bullets: [],
        },
      ],
    };
    // The engine renders with blank separators between items; the
    // semantic lines are everything else, in order. If either side
    // ever drifts, this lock fails BEFORE a quote-highlight can point
    // at a line the engine never saw.
    const rendered = renderSectionText(section)
      .split('\n')
      .filter((line) => line !== '');
    expect(rendered).toEqual(profileSectionLines(section));
  });
});
