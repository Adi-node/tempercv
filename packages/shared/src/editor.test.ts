import { describe, expect, it } from 'vitest';
import {
  bulletForFinding,
  type EditorFinding,
  findingsBySection,
  maskSections,
  roastSections,
} from './editor';
import type { ProfileSection } from './profile';

const section = (
  title: string,
  bullets: string[],
  extra: Partial<ProfileSection> = {},
): ProfileSection => ({
  kind: 'projects',
  title,
  items: [
    {
      id: 'projects:1',
      heading: 'App',
      subheading: null,
      dates: null,
      bullets,
    },
  ],
  ...extra,
});

const finding = (
  quote: string,
  itemRef: string | null = 'projects:1',
): EditorFinding => ({
  id: '00000000-0000-4000-8000-000000000000',
  severity: 'minor',
  quote,
  itemRef,
  reason: 'r',
});

describe('roastSections', () => {
  it('drops hidden sections, bold markers and blank bullets', () => {
    const out = roastSections([
      section('A', ['Built **fast** API', '  ']),
      section('B', ['x'], { hidden: true }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].items[0].bullets).toEqual(['Built fast API']);
  });

  it('leaves an unedited profile byte-identical (the cache key holds)', () => {
    // Key order as Postgres jsonb returns it, not as the schema lists it.
    const sections: ProfileSection[] = [
      {
        kind: 'projects',
        items: [
          {
            id: 'projects:1',
            dates: null,
            bullets: ['Built an API'],
            heading: 'App',
            subheading: null,
          },
        ],
        title: 'A',
      },
    ];
    expect(JSON.stringify(roastSections(sections))).toBe(
      JSON.stringify(sections),
    );
  });
});

describe('maskSections', () => {
  it('masks contact details typed into any field', () => {
    const [out] = maskSections(
      [
        section('A', [
          'Mail jane.roe@example.com or see github.com/janeroe',
          'By JANE ROE',
          '[NAME]',
        ]),
      ],
      'Jane Roe',
    );
    expect(out.items[0].bullets).toEqual([
      'Mail [EMAIL] or see [LINK]',
      'By [NAME]',
      '[NAME]',
    ]);
  });
});

describe('findingsBySection', () => {
  const sections = [section('A', ['one line']), section('B', ['other line'])];

  it('places by quote when item ids repeat across sections', () => {
    const out = findingsBySection(sections, [finding('other line')]);
    expect(out.sections[0]).toHaveLength(0);
    expect(out.sections[1]).toHaveLength(1);
  });

  it('counts an edited or deleted line as outdated', () => {
    const out = findingsBySection(sections, [
      finding('gone'),
      finding('', 'projects:9'),
    ]);
    expect(out.outdated).toBe(2);
  });

  it('keeps whole-resume findings general and item findings on the item', () => {
    const out = findingsBySection(sections, [finding('', null), finding('')]);
    expect(out.general).toHaveLength(1);
    expect(out.sections[0]).toHaveLength(1);
  });

  it('matches through bold markers', () => {
    const out = findingsBySection(
      [section('A', ['one **line**'])],
      [finding('one line')],
    );
    expect(out.sections[0]).toHaveLength(1);
  });
});

describe('bulletForFinding', () => {
  const sections = [
    {
      kind: 'projects' as const,
      title: 'Projects',
      items: [
        {
          id: 'projects:1',
          heading: 'Inventory app',
          subheading: null,
          dates: null,
          bullets: ['Worked on a **REST** API'],
        },
      ],
    },
  ];

  it('finds the bullet holding the quote, bold markers aside', () => {
    expect(
      bulletForFinding(sections, {
        quote: 'Worked on a REST API',
        itemRef: 'projects:1',
      }),
    ).toEqual({ itemId: 'projects:1', bullet: 'Worked on a **REST** API' });
  });

  it('is null for a heading quote, no quote, another item or a hidden section', () => {
    const at = (quote: string, itemRef: string | null) =>
      bulletForFinding(sections, { quote, itemRef });
    expect(at('Inventory app', 'projects:1')).toBeNull();
    expect(at('', null)).toBeNull();
    expect(at('REST API', 'projects:2')).toBeNull();
    expect(
      bulletForFinding([{ ...sections[0], hidden: true }], {
        quote: 'REST API',
        itemRef: null,
      }),
    ).toBeNull();
  });
});

describe('entry links and empty sections (P3.9)', () => {
  const linked = section('A', ['Built an API']);
  linked.items[0].links = ['https://github.com/test-person/app'];
  const blank = section('B', ['  ']);
  blank.items[0].heading = null;

  it('never carries a link URL into what a roast or LLM reads', () => {
    for (const out of [roastSections([linked]), maskSections([linked], null)]) {
      expect(out[0]?.items[0]).not.toHaveProperty('links');
    }
    expect(linked.items[0].links).toHaveLength(1);
  });

  it('leaves out a section with nothing typed in it', () => {
    const empty: ProfileSection = { kind: 'other', title: 'C', items: [] };
    expect(roastSections([blank, empty, linked]).map((s) => s.title)).toEqual([
      'A',
    ]);
  });

  it('keeps a quote of a printed link line as general, not outdated', () => {
    const quoted = finding('Source: GitHub', null);
    const badges = findingsBySection([linked], [quoted], ['Source:  GitHub']);
    expect(badges.general).toEqual([quoted]);
    expect(badges.outdated).toBe(0);
    expect(findingsBySection([linked], [quoted]).outdated).toBe(1);
  });

  it('still counts a deleted entry as outdated when there are link lines', () => {
    const gone = finding('', 'projects:9');
    const badges = findingsBySection([linked], [gone], ['Source: GitHub']);
    expect(badges).toMatchObject({ general: [], outdated: 1 });
  });
});
