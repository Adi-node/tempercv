import { describe, expect, it } from 'vitest';
import { sectionEstimate, sectionTargets } from './improve-section';
import type { ProfileSection } from './profile';

const section = (...items: string[][]): ProfileSection => ({
  kind: 'projects',
  title: 'PROJECTS',
  items: items.map((bullets, i) => ({
    id: `p${i}`,
    heading: `Project ${i}`,
    subheading: null,
    dates: null,
    bullets,
  })),
});
const bullets = (s: ProfileSection, name: string | null = null) =>
  sectionTargets(s, name).map((t) => t.bullet);

describe('sectionTargets', () => {
  it('lists bullets in document order, unchanged', () => {
    const s = section(
      ['- Built a **Redis** cache', 'Wrote tests'],
      ['Shipped'],
    );
    expect(sectionTargets(s, null)).toEqual([
      { itemId: 'p0', bullet: '- Built a **Redis** cache' },
      { itemId: 'p0', bullet: 'Wrote tests' },
      { itemId: 'p1', bullet: 'Shipped' },
    ]);
  });

  it('gives nothing for a hidden section', () => {
    expect(sectionTargets({ ...section(['A']), hidden: true }, null)).toEqual(
      [],
    );
  });

  it('skips blank and over-long bullets', () => {
    const s = section([
      '',
      '   ',
      '-',
      '• ',
      '****',
      '- ** **',
      'a'.repeat(2001),
    ]);
    expect(bullets(s)).toEqual([]);
    expect(bullets(section(['a'.repeat(2000)]))).toHaveLength(1);
  });

  it('skips bullets holding contact details', () => {
    const s = section([
      'Mail me at someone@example.com',
      'Code at github.com/someone/repo',
      'Call 98765 43210',
      'Portfolio of Asha **Verma**',
      'Kept this one',
    ]);
    expect(bullets(s, 'Asha Verma')).toEqual(['Kept this one']);
  });

  it('keeps a bullet that already carries a mask token', () => {
    expect(bullets(section(['Hosted at [LINK] for users']))).toHaveLength(1);
  });

  it('lists identical bullets once per item', () => {
    const s = section(['Same', 'Same'], ['Same']);
    expect(sectionTargets(s, null)).toEqual([
      { itemId: 'p0', bullet: 'Same' },
      { itemId: 'p1', bullet: 'Same' },
    ]);
  });

  it('handles a section with no items or bullets', () => {
    expect(sectionTargets(section(), null)).toEqual([]);
    expect(sectionTargets(section([]), null)).toEqual([]);
  });
});

describe('sectionEstimate', () => {
  it.each([
    [5, 0, 20, { run: 5, skipped: 0, remaining: 20 }],
    [5, 18, 20, { run: 2, skipped: 3, remaining: 2 }],
    [5, 20, 20, { run: 0, skipped: 5, remaining: 0 }],
    [5, 25, 20, { run: 0, skipped: 5, remaining: 0 }],
    [0, 3, 20, { run: 0, skipped: 0, remaining: 17 }],
  ])('%i targets, %i of %i used', (targets, used, limit, expected) => {
    expect(sectionEstimate(targets, used, limit)).toEqual(expected);
  });
});
