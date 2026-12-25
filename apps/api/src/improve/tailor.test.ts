import type {
  JdKeywords,
  ProfileItem,
  ProfileSection,
  ProfileSectionKind,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { tailorSections } from './tailor';

const item = (
  id: string,
  heading: string | null,
  bullets: string[] = [],
  subheading: string | null = null,
): ProfileItem => ({ id, heading, subheading, dates: null, bullets });

const section = (
  kind: ProfileSectionKind,
  items: ProfileItem[],
  hidden?: boolean,
): ProfileSection => ({
  kind,
  title: kind.toUpperCase(),
  items,
  ...(hidden === undefined ? {} : { hidden }),
});

const jd = (required: string[], preferred: string[] = []): JdKeywords => ({
  version: 'v2',
  required,
  preferred,
});

const ids = (s: ProfileSection) => s.items.map((i) => i.id);

describe('tailorSections', () => {
  it('moves the most relevant project first and says why', () => {
    const input = [
      section('projects', [
        item('a', 'Portfolio', ['Wrote HTML pages']),
        item('b', '**Deployer**', ['Shipped with Docker on AWS']),
      ]),
    ];
    const result = tailorSections(input, jd(['Docker', 'AWS']));
    expect(ids(result.sections[0])).toEqual(['b', 'a']);
    expect(result.moves).toEqual([
      'Moved the project "Deployer" to position 1 (matches Docker, AWS).',
    ]);
  });

  it('weighs a required hit above a preferred one, and counts it once', () => {
    const input = [
      section('projects', [
        item('pref', 'One', ['Redis', 'Redis again', 'more Redis']),
        item('req', 'Two', ['Used Docker']),
      ]),
    ];
    const result = tailorSections(input, jd(['Docker'], ['Redis']));
    expect(ids(result.sections[0])).toEqual(['req', 'pref']);
  });

  it('keeps the original order on ties', () => {
    const input = [
      section('projects', [
        item('a', 'A', ['nothing']),
        item('b', 'B', ['Docker']),
        item('c', 'C', ['also nothing']),
        item('d', 'D', ['Docker too']),
      ]),
    ];
    const result = tailorSections(input, jd(['Docker']));
    expect(ids(result.sections[0])).toEqual(['b', 'd', 'a', 'c']);
  });

  it('accepts any member of a choice, and implied skills', () => {
    const input = [
      section('projects', [
        item('a', 'A', ['Styled with CSS']),
        item('b', 'B', ['Built a Django site']),
      ]),
    ];
    const result = tailorSections(input, jd(['Java or Python or Go']));
    expect(ids(result.sections[0])).toEqual(['b', 'a']);
    expect(result.moves[0]).toContain('(matches Python)');
    expect(result.matched).toEqual(['Java or Python or Go']);
  });

  it('reorders bullets but never experience items', () => {
    const input = [
      section('experience', [
        item('new', 'Intern', ['Fixed bugs', 'Wrote docs']),
        item('old', 'Volunteer', ['Taught peers', 'Containerised with Docker']),
      ]),
    ];
    const result = tailorSections(input, jd(['Docker']));
    expect(ids(result.sections[0])).toEqual(['new', 'old']);
    expect(result.sections[0].items[1].bullets).toEqual([
      'Containerised with Docker',
      'Taught peers',
    ]);
    expect(result.moves).toEqual(['Reordered the bullets of "Volunteer".']);
  });

  it('leaves hidden sections and other kinds alone', () => {
    const items = [item('a', 'A', ['x', 'Docker']), item('b', 'B', ['Docker'])];
    const input = [
      section('projects', items, true),
      section('education', items),
      section('other', items),
    ];
    const result = tailorSections(input, jd(['Docker']));
    result.sections.forEach((s, i) => {
      expect(s).toBe(input[i]);
    });
    expect(result.moves).toEqual([]);
  });

  it('reports matched and missing from the visible resume, required first', () => {
    const input = [
      section('skills', [item('s', 'Tools', ['Git, Redis'])]),
      section('projects', [item('p', 'P', ['Used Docker'])], true),
    ];
    const result = tailorSections(
      input,
      jd(['Docker', 'Git'], ['AWS', 'Redis']),
    );
    expect(result.matched).toEqual(['Git', 'Redis']);
    expect(result.missing).toEqual(['Docker', 'AWS']);
  });

  it('handles a null heading', () => {
    const input = [
      section('projects', [
        item('a', 'A'),
        item('b', null, ['plain', 'Docker']),
      ]),
    ];
    const result = tailorSections(input, jd(['Docker']));
    expect(result.moves).toEqual([
      'Moved an untitled project to position 1 (matches Docker).',
      'Reordered the bullets of an untitled project.',
    ]);
  });

  it('does not mutate the input, and keeps every key in order', () => {
    const input: ProfileSection[] = [
      {
        hidden: false,
        items: [
          item('a', 'A', ['one']),
          {
            bullets: ['x', 'Docker'],
            id: 'b',
            dates: null,
            heading: 'B',
            subheading: null,
          },
        ],
        title: 'Projects',
        kind: 'projects',
      },
    ];
    const before = JSON.stringify(input);
    const result = tailorSections(input, jd(['Docker']));
    expect(JSON.stringify(input)).toBe(before);
    expect(Object.keys(result.sections[0])).toEqual(Object.keys(input[0]));
    expect(Object.keys(result.sections[0].items[0])).toEqual(
      Object.keys(input[0].items[1]),
    );
    expect(result.sections[0].items[0].bullets).toEqual(['Docker', 'x']);
  });

  it('changes nothing when the job names no keywords', () => {
    const input = [section('projects', [item('a', 'A', ['Docker'])])];
    const result = tailorSections(input, jd([]));
    expect(result).toEqual({
      sections: input,
      matched: [],
      missing: [],
      moves: [],
    });
  });
});
