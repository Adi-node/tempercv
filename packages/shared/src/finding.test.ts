import { describe, expect, it } from 'vitest';
import {
  FindingCategorySchema,
  FindingSeveritySchema,
  RatingSchema,
  ReportFindingSchema,
  RoastFindingSchema,
  RoastReportInputSchema,
  RoastReportSchema,
  RoastReportStatsSchema,
  SectionAnalysisOutputSchema,
  SectionFindingsSchema,
  VerdictOutputSchema,
} from './finding';

const VALID_FINDING = {
  check: 'text.buzzwords',
  category: 'content',
  severity: 'minor',
  quote: 'Passionate team player who thinks outside the box.',
  itemRef: 'experience:1',
  neutralReason: 'Three buzzwords with no concrete evidence behind them.',
  fixDirection: 'Replace each with what you actually did and a number.',
} as const;

describe('RoastFindingSchema', () => {
  it('accepts a fully populated finding', () => {
    const parsed = RoastFindingSchema.parse(VALID_FINDING);
    expect(parsed.check).toBe('text.buzzwords');
    expect(parsed.severity).toBe('minor');
  });

  it('accepts a structural finding with no quote and no item', () => {
    const parsed = RoastFindingSchema.parse({
      ...VALID_FINDING,
      check: 'structure.page_count',
      category: 'formatting',
      quote: null,
      itemRef: null,
    });
    expect(parsed.quote).toBeNull();
    expect(parsed.itemRef).toBeNull();
  });

  it('rejects a severity or category the blueprint does not define', () => {
    expect(
      RoastFindingSchema.safeParse({
        ...VALID_FINDING,
        severity: 'brutal',
      }).success,
    ).toBe(false);
    expect(
      RoastFindingSchema.safeParse({
        ...VALID_FINDING,
        category: 'style',
      }).success,
    ).toBe(false);
    expect(FindingSeveritySchema.safeParse('critical').success).toBe(true);
    expect(FindingCategorySchema.safeParse('evidence').success).toBe(true);
  });

  it('rejects an empty reason or fix direction', () => {
    expect(
      RoastFindingSchema.safeParse({ ...VALID_FINDING, neutralReason: '' })
        .success,
    ).toBe(false);
    expect(
      RoastFindingSchema.safeParse({ ...VALID_FINDING, fixDirection: '' })
        .success,
    ).toBe(false);
  });

  it('rejects an empty check id', () => {
    expect(
      RoastFindingSchema.safeParse({ ...VALID_FINDING, check: '' }).success,
    ).toBe(false);
  });
});

const VALID_LLM_FINDING = {
  quote: 'Worked on a website using various technologies.',
  severity: 'major',
  category: 'content',
  reason: 'The bullet names no technology and no outcome.',
  fixDirection: 'Name the stack and one concrete result.',
} as const;

describe('SectionAnalysisOutputSchema (the P2.3 LLM contract)', () => {
  it('accepts one shape-valid finding', () => {
    const parsed = SectionAnalysisOutputSchema.parse({
      findings: [VALID_LLM_FINDING],
    });
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0].severity).toBe('major');
  });

  it('accepts the honest empty answer — nothing wrong, nothing reported', () => {
    expect(
      SectionAnalysisOutputSchema.parse({ findings: [] }).findings,
    ).toEqual([]);
  });

  it('allows critical — the severity reserved for LLM-judged findings', () => {
    expect(
      SectionAnalysisOutputSchema.safeParse({
        findings: [{ ...VALID_LLM_FINDING, severity: 'critical' }],
      }).success,
    ).toBe(true);
  });

  it('rejects the evidence category: the section call never sees evidence rows', () => {
    expect(
      SectionAnalysisOutputSchema.safeParse({
        findings: [{ ...VALID_LLM_FINDING, category: 'evidence' }],
      }).success,
    ).toBe(false);
  });

  it('rejects a missing quote, reason or fix direction', () => {
    expect(
      SectionAnalysisOutputSchema.safeParse({
        findings: [{ ...VALID_LLM_FINDING, quote: '' }],
      }).success,
    ).toBe(false);
    expect(
      SectionAnalysisOutputSchema.safeParse({
        findings: [{ ...VALID_LLM_FINDING, reason: '' }],
      }).success,
    ).toBe(false);
    expect(
      SectionAnalysisOutputSchema.safeParse({
        findings: [{ ...VALID_LLM_FINDING, fixDirection: '' }],
      }).success,
    ).toBe(false);
  });
});

const VALID_PROFILE_SECTION = {
  kind: 'experience',
  title: 'EXPERIENCE',
  items: [
    {
      id: 'experience:1',
      heading: 'Intern at Sample Corp',
      subheading: null,
      dates: null,
      bullets: ['Worked on a website using various technologies.'],
    },
  ],
} as const;

describe('RatingSchema (P2.4 — code-computed, never LLM-chosen)', () => {
  it("accepts exactly the blueprint's three labels", () => {
    expect(RatingSchema.safeParse('weak').success).toBe(true);
    expect(RatingSchema.safeParse('ok').success).toBe(true);
    expect(RatingSchema.safeParse('strong').success).toBe(true);
  });

  it('rejects any other label', () => {
    expect(RatingSchema.safeParse('good').success).toBe(false);
    expect(RatingSchema.safeParse('').success).toBe(false);
  });
});

describe('RoastReportSchema (the P2.4 report contract)', () => {
  const VALID_REPORT_FINDING = {
    ...VALID_FINDING,
    quote: 'Passionate team player who thinks outside the box.',
  };

  it('accepts a full report: ratings, top findings, findings, stats', () => {
    const parsed = RoastReportSchema.parse({
      ratings: {
        impact: 'weak',
        clarity: 'ok',
        relevance: 'strong',
        structure: 'weak',
      },
      topFindings: [VALID_REPORT_FINDING],
      findings: [VALID_REPORT_FINDING],
      stats: { droppedQuotes: 1, mergedDuplicates: 2, cappedFindings: 3 },
    });
    expect(parsed.ratings.impact).toBe('weak');
    expect(parsed.stats.mergedDuplicates).toBe(2);
  });

  it('rejects a rating the blueprint does not define', () => {
    expect(
      RoastReportSchema.safeParse({
        ratings: {
          impact: 'bad',
          clarity: 'ok',
          relevance: 'ok',
          structure: 'ok',
        },
        topFindings: [],
        findings: [],
        stats: { droppedQuotes: 0, mergedDuplicates: 0, cappedFindings: 0 },
      }).success,
    ).toBe(false);
  });

  it('rejects a null quote — the report shape maps structural nulls to empty string', () => {
    expect(
      ReportFindingSchema.safeParse({ ...VALID_FINDING, quote: null }).success,
    ).toBe(false);
    expect(
      ReportFindingSchema.safeParse({ ...VALID_FINDING, quote: '' }).success,
    ).toBe(true);
  });

  it('rejects negative stats — drops are counted, never invented', () => {
    expect(
      RoastReportStatsSchema.safeParse({
        droppedQuotes: -1,
        mergedDuplicates: 0,
        cappedFindings: 0,
      }).success,
    ).toBe(false);
  });
});

describe('RoastReportInputSchema (what the report builder consumes)', () => {
  it('accepts sections, code findings and per-section analysis findings', () => {
    const parsed = RoastReportInputSchema.parse({
      sections: [VALID_PROFILE_SECTION],
      codeFindings: [VALID_FINDING],
      sectionFindings: [
        {
          sectionIndex: 0,
          findings: [
            {
              ...VALID_FINDING,
              check: 'analysis.experience',
              quote: 'Worked on a website using various technologies.',
            },
          ],
        },
      ],
    });
    expect(parsed.sections).toHaveLength(1);
    expect(parsed.sectionFindings[0].sectionIndex).toBe(0);
  });

  it('rejects a negative section index', () => {
    expect(
      SectionFindingsSchema.safeParse({
        sectionIndex: -1,
        findings: [],
      }).success,
    ).toBe(false);
  });
});

describe('VerdictOutputSchema (the P2.5 LLM contract)', () => {
  it('accepts a verdict with strengths', () => {
    const parsed = VerdictOutputSchema.parse({
      verdict: 'The resume reads cleanly but several entries lack dates.',
      strengths: ['No typos or inconsistent dates were flagged.'],
    });
    expect(parsed.strengths).toHaveLength(1);
  });

  it('trims the verdict and every strength — whitespace never reaches storage', () => {
    const parsed = VerdictOutputSchema.parse({
      verdict: '  Solid projects, vague bullets. ',
      strengths: ['  No skills were flagged as unproven.  '],
    });
    expect(parsed.verdict).toBe('Solid projects, vague bullets.');
    expect(parsed.strengths[0]).toBe('No skills were flagged as unproven.');
  });

  it('rejects a whitespace-only verdict — min(1) runs after the trim', () => {
    expect(VerdictOutputSchema.safeParse({ verdict: '   ' }).success).toBe(
      false,
    );
  });

  it('rejects an empty strength string but accepts the honest empty list', () => {
    expect(
      VerdictOutputSchema.safeParse({
        verdict: 'Every dimension was flagged.',
        strengths: ['No skills were flagged as unproven.', ''],
      }).success,
    ).toBe(false);
    const honest = VerdictOutputSchema.parse({
      verdict: 'Every dimension was flagged.',
      strengths: [],
    });
    expect(honest.strengths).toEqual([]);
  });
});
