import { describe, expect, it } from 'vitest';
import { profileSectionLines } from './profile';
import {
  RoastFindingResponseSchema,
  RoastProgressEventSchema,
  RoastProgressSchema,
  RoastReportResponseSchema,
  RoastRunResponseSchema,
  RoastStartRequestSchema,
} from './roast-run';

const VALID_FINDING = {
  id: '0b6f6c34-1a2b-4c5d-8e9f-001122334455',
  severity: 'major',
  category: 'missing_information',
  quote: 'Intern — Resume Roaster',
  itemRef: 'experience:1',
  reason: 'The internship entry has no dates.',
  fixDirection: "Add the internship's start and end months.",
  toneTexts: {
    savage: {
      reason: 'An internship with no dates. Did it even happen?',
      fixDirection: 'Months in, months out. Recruiters ask.',
    },
  },
} as const;

const VALID_REPORT = {
  ratings: {
    impact: 'ok',
    clarity: 'strong',
    relevance: 'strong',
    structure: 'weak',
  },
  verdict: 'The resume reads clearly, but missing dates hold it back.',
  strengths: ['No typos or inconsistent dates were flagged'],
  findings: [VALID_FINDING],
  topFindingIds: [VALID_FINDING.id],
  toneTexts: {},
} as const;

const VALID_RUN = {
  resume: { id: '0b6f6c34-1a2b-4c5d-8e9f-001122334455' },
  run: { id: '1c7f7d45-2b3c-4d6e-9f0a-112233445566', status: 'complete' },
  report: VALID_REPORT,
} as const;

describe('RoastStartRequestSchema', () => {
  it('accepts an empty body — tone defaults server-side, JD is optional', () => {
    expect(RoastStartRequestSchema.parse({})).toEqual({});
  });

  it('accepts a tone and a trimmed job description', () => {
    const parsed = RoastStartRequestSchema.parse({
      tone: 'savage',
      jdText: '  Senior frontend engineer, React and TypeScript.  ',
    });
    expect(parsed.tone).toBe('savage');
    expect(parsed.jdText).toBe(
      'Senior frontend engineer, React and TypeScript.',
    );
  });

  it('accepts an explicit null JD', () => {
    expect(RoastStartRequestSchema.parse({ jdText: null }).jdText).toBeNull();
  });

  it('rejects an unknown tone', () => {
    expect(() => RoastStartRequestSchema.parse({ tone: 'brutal' })).toThrow();
  });

  it('rejects a job description over the cap', () => {
    expect(() =>
      RoastStartRequestSchema.parse({ jdText: 'x'.repeat(20001) }),
    ).toThrow();
  });
});

describe('RoastProgressSchema and RoastProgressEventSchema', () => {
  it('accepts a live sections stage with completion indexes', () => {
    const progress = RoastProgressSchema.parse({
      stage: 'sections',
      message: 'Analyzing your sections…',
      sectionsTotal: 4,
      sectionsDone: [0, 2],
    });
    expect(progress.sectionsDone).toEqual([0, 2]);
  });

  it('rejects an empty message — the UI always gets a human line', () => {
    expect(() =>
      RoastProgressSchema.parse({ stage: 'verdict', message: '' }),
    ).toThrow();
  });

  it('accepts a terminal event without progress detail', () => {
    const event = RoastProgressEventSchema.parse({
      run: { id: '1c7f7d45-2b3c-4d6e-9f0a-112233445566', status: 'failed' },
      message: 'The roast could not be completed — nothing was charged.',
    });
    expect(event.progress).toBeUndefined();
  });
});

describe('RoastFindingResponseSchema', () => {
  it('accepts a finding with stored tone rewrites beside the neutral wording', () => {
    const parsed = RoastFindingResponseSchema.parse(VALID_FINDING);
    expect(parsed.toneTexts.savage?.reason).toContain('dates');
    expect(parsed.reason).toBe(VALID_FINDING.reason);
  });

  it('accepts a structural finding — empty quote, no item, no tones', () => {
    const parsed = RoastFindingResponseSchema.parse({
      ...VALID_FINDING,
      quote: '',
      itemRef: null,
      toneTexts: {},
    });
    expect(parsed.quote).toBe('');
    expect(parsed.itemRef).toBeNull();
  });

  it('rejects an unknown severity', () => {
    expect(() =>
      RoastFindingResponseSchema.parse({
        ...VALID_FINDING,
        severity: 'brutal',
      }),
    ).toThrow();
  });
});

describe('RoastReportResponseSchema', () => {
  it('accepts the full report with tone texts for the run-level wording', () => {
    const parsed = RoastReportResponseSchema.parse({
      ...VALID_REPORT,
      toneTexts: {
        gentle: {
          verdict: 'A clear resume with a date or two to add.',
          strengths: VALID_REPORT.strengths,
        },
      },
    });
    expect(parsed.toneTexts.gentle?.verdict).toContain('date');
  });

  it('accepts the honest empty strengths array', () => {
    const parsed = RoastReportResponseSchema.parse({
      ...VALID_REPORT,
      strengths: [],
      topFindingIds: [],
    });
    expect(parsed.strengths).toEqual([]);
  });

  it('rejects a topFindingIds entry that is not a uuid', () => {
    expect(() =>
      RoastReportResponseSchema.parse({
        ...VALID_REPORT,
        topFindingIds: ['not-a-uuid'],
      }),
    ).toThrow();
  });
});

describe('RoastRunResponseSchema', () => {
  it('accepts a complete run with its report', () => {
    const parsed = RoastRunResponseSchema.parse(VALID_RUN);
    expect(parsed.run.status).toBe('complete');
    expect(parsed.report?.findings).toHaveLength(1);
  });

  it('accepts a running run with live progress and no report', () => {
    const parsed = RoastRunResponseSchema.parse({
      resume: VALID_RUN.resume,
      run: { id: VALID_RUN.run.id, status: 'running' },
      progress: {
        stage: 'formatting',
        message: 'Reading formatting & structure…',
      },
    });
    expect(parsed.report).toBeUndefined();
    expect(parsed.progress?.stage).toBe('formatting');
  });

  it('accepts the cached flag — a free response', () => {
    const parsed = RoastRunResponseSchema.parse({
      ...VALID_RUN,
      run: { ...VALID_RUN.run, cached: true },
    });
    expect(parsed.run.cached).toBe(true);
  });
});

describe('profileSectionLines', () => {
  it('lists the title and every item field in render order, skipping nulls', () => {
    expect(
      profileSectionLines({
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
      }),
    ).toEqual([
      'EXPERIENCE',
      'Intern — Resume Roaster',
      'Built Resume Roaster, a tool that parses resumes',
      'Tutor',
      'CS Department',
      'Jan 2024 – May 2024',
    ]);
  });
});
