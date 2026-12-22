import { describe, expect, it } from 'vitest';
import {
  FindingCategorySchema,
  FindingSeveritySchema,
  RoastFindingSchema,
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
