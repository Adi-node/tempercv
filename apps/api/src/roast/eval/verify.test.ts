import type { ProfileSection } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  checkQuotes,
  contactSecrets,
  countDuplicates,
  countPerSection,
  countPrivacyHits,
  type EvalFinding,
  sectionIndexOf,
} from './verify';

const section = (title: string, bullets: string[]): ProfileSection => ({
  kind: 'projects',
  title,
  items: [
    {
      id: 'projects:1',
      heading: null,
      subheading: null,
      dates: null,
      bullets,
    },
  ],
});

const finding = (over: Partial<EvalFinding>): EvalFinding => ({
  category: 'content',
  quote: null,
  itemRef: null,
  neutralReason: 'reason',
  ...over,
});

const SECTIONS = [
  section('Projects', ['Built a parser', 'Wrote tests']),
  section('More Projects', ['Shipped an app']),
];

describe('checkQuotes', () => {
  it('accepts a line of a section or of the masked parse text', () => {
    const result = checkQuotes(
      [
        finding({ quote: 'Built   a parser' }),
        finding({ quote: 'Mail [EMAIL]' }),
        finding({ quote: '' }),
      ],
      SECTIONS,
      'Mail a@example.com',
      null,
    );
    expect(result).toEqual({
      quoted: 2,
      verified: 2,
      invented: [],
      onlyUnmasked: 0,
    });
  });

  it('flags invented, two-line and unmasked quotes', () => {
    const result = checkQuotes(
      [
        finding({ quote: 'Led a team' }),
        finding({ quote: 'Built a parser Wrote tests' }),
        finding({ quote: 'Mail a@example.com' }),
      ],
      SECTIONS,
      'Mail a@example.com',
      null,
    );
    expect(result.invented).toEqual([0, 1, 2]);
    expect(result.onlyUnmasked).toBe(1);
  });
});

describe('countDuplicates', () => {
  it('counts repeats of quote+category and of reason text', () => {
    expect(
      countDuplicates([
        finding({ quote: 'x', neutralReason: 'a' }),
        finding({ quote: 'x', neutralReason: 'b' }),
        finding({ quote: 'x', category: 'errors', neutralReason: 'a' }),
        finding({ neutralReason: 'c' }),
        finding({ neutralReason: 'd' }),
      ]),
    ).toEqual({ sameQuoteAndCategory: 1, sameReason: 1 });
  });
});

describe('sections and the cap', () => {
  it('maps by itemRef + quote, then by quote, else global', () => {
    const at = (over: Partial<EvalFinding>) =>
      sectionIndexOf(finding(over), SECTIONS);
    expect(at({ itemRef: 'projects:1', quote: 'Shipped an app' })).toBe(1);
    expect(at({ quote: 'Wrote tests' })).toBe(0);
    expect(at({})).toBeNull();
  });

  it('reports sections over the cap', () => {
    const many = [
      ...Array.from({ length: 6 }, () => finding({ quote: 'Wrote tests' })),
      finding({}),
    ];
    expect(countPerSection(many, SECTIONS, 5)).toEqual({
      max: 6,
      overCap: 1,
      global: 1,
    });
  });
});

describe('privacy', () => {
  const secrets = contactSecrets(
    'Sample Person\nsample@example.com\n+91 98765 43210',
    { name: 'Sample Person', email: null, phone: null },
  );

  it('counts each leaked contact value', () => {
    expect(
      countPrivacyHits(
        'SAMPLE  PERSON sample@example.com +91 98765 43210',
        secrets,
      ),
    ).toBe(3);
  });

  it('is zero on a masked prompt', () => {
    expect(
      countPrivacyHits('[NAME] [EMAIL] [PHONE] Samples Personal', secrets),
    ).toBe(0);
  });
});
