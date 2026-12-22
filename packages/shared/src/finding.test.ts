import { describe, expect, it } from 'vitest';
import {
  FindingCategorySchema,
  FindingSeveritySchema,
  RoastFindingSchema,
  SectionAnalysisOutputSchema,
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
