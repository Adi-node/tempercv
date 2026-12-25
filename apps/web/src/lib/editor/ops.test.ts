import type { ProfileSection } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  addBullet,
  addItem,
  addSection,
  applyCleanup,
  deleteItem,
  deleteSection,
  moveSection,
  removeBullet,
  setBullet,
  setItemField,
  setItemLinks,
  setSectionKind,
  setSectionTitle,
  setSummary,
  toggleHidden,
} from './ops';

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) {
      freeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

const item = (id: string) => ({
  id,
  heading: 'H',
  subheading: null,
  dates: null,
  bullets: ['one', 'two'],
});

const sections: ProfileSection[] = freeze([
  { kind: 'projects', title: 'A', items: [item('p1'), item('p2')] },
  { kind: 'projects', title: 'B', items: [item('p1')] },
]);

const titles = (list: ProfileSection[]) => list.map((s) => s.title);

describe('section ops', () => {
  it('moves, and ignores moves off either end', () => {
    expect(titles(moveSection(sections, 0, 1))).toEqual(['B', 'A']);
    expect(titles(moveSection(sections, 1, -1))).toEqual(['B', 'A']);
    expect(moveSection(sections, 0, -1)).toBe(sections);
    expect(moveSection(sections, 1, 1)).toBe(sections);
    expect(moveSection(sections, 5, -1)).toBe(sections);
  });

  it('toggles hidden and removes the property on unhide', () => {
    const hidden = toggleHidden(sections, 0);
    expect(hidden[0]?.hidden).toBe(true);
    expect(toggleHidden(hidden, 0)[0]).not.toHaveProperty('hidden');
    expect(toggleHidden(sections, 9)).toBe(sections);
  });

  it('deletes a section or an item by index, despite repeated ids', () => {
    expect(titles(deleteSection(sections, 0))).toEqual(['B']);
    expect(deleteSection(sections, 9)).toBe(sections);
    const next = deleteItem(sections, 1, 0);
    expect(next[1]?.items).toEqual([]);
    expect(next[0]).toBe(sections[0]);
    expect(deleteItem(sections, 1, 4)).toBe(sections);
  });

  it('sets a title, ignoring blank or unchanged ones', () => {
    expect(titles(setSectionTitle(sections, 1, 'C'))).toEqual(['A', 'C']);
    expect(setSectionTitle(sections, 1, '  ')).toBe(sections);
    expect(setSectionTitle(sections, 1, 'B')).toBe(sections);
  });
});

describe('item ops', () => {
  it('sets fields, turning empty into null', () => {
    const next = setItemField(sections, 0, 1, 'dates', '2025');
    expect(next[0]?.items[1]?.dates).toBe('2025');
    expect(
      setItemField(sections, 0, 0, 'heading', '')[0]?.items[0]?.heading,
    ).toBeNull();
    expect(setItemField(sections, 0, 0, 'subheading', '')).toBe(sections);
    expect(setItemField(sections, 0, 7, 'dates', 'x')).toBe(sections);
  });

  it('sets a bullet with newlines flattened', () => {
    const next = setBullet(sections, 0, 0, 1, 'a\r\nb\nc');
    expect(next[0]?.items[0]?.bullets).toEqual(['one', 'a b c']);
    expect(setBullet(sections, 0, 0, 0, 'one')).toBe(sections);
    expect(setBullet(sections, 0, 0, 9, 'x')).toBe(sections);
  });

  it('adds and removes bullets', () => {
    expect(addBullet(sections, 0, 0)[0]?.items[0]?.bullets).toEqual([
      'one',
      'two',
      '',
    ]);
    expect(removeBullet(sections, 0, 0, 0)[0]?.items[0]?.bullets).toEqual([
      'two',
    ]);
    expect(removeBullet(sections, 0, 0, 9)).toBe(sections);
    expect(addBullet(sections, 9, 0)).toBe(sections);
  });
});

describe('setSummary and applyCleanup (P3.5)', () => {
  const skills = {
    kind: 'skills' as const,
    title: 'Skills',
    items: [],
  };

  it('adds the summary on top, then replaces it', () => {
    const once = setSummary([skills], 'First.');
    expect(once.map((s) => s.title)).toEqual(['Summary', 'Skills']);
    const twice = setSummary(once, 'Second.');
    expect(twice).toHaveLength(2);
    expect(twice[0].items[0].bullets).toEqual(['Second.']);
  });

  it('leaves a section that changed since the cleanup was computed', () => {
    const after = { ...skills, title: 'Cleaned' };
    expect(applyCleanup([skills], 0, skills, after)).toEqual([after]);
    const edited = [{ ...skills, title: 'Edited' }];
    expect(applyCleanup(edited, 0, skills, after)).toBe(edited);
  });
});

describe('adding and typing (P3.9)', () => {
  const ids = (list: ProfileSection[]) =>
    list.flatMap((s) => s.items.map((i) => i.id));

  it('adds a section with one blank entry and an unused id', () => {
    const once = freeze(addSection(sections, 'projects'));
    const twice = addSection(once, 'projects');
    expect(twice.at(-1)).toEqual({
      kind: 'projects',
      title: 'Projects',
      items: [
        {
          id: 'projects:2',
          heading: null,
          subheading: null,
          dates: null,
          bullets: [''],
        },
      ],
    });
    expect(once.at(-1)?.items[0]?.id).toBe('projects:1');
  });

  it('adds entries with ids unused anywhere in the resume', () => {
    const once = freeze(addItem(addSection(sections, 'projects'), 0));
    const out = addItem(once, 1);
    expect(ids(out).filter((id) => id.startsWith('projects:'))).toEqual([
      'projects:2',
      'projects:3',
      'projects:1',
    ]);
    expect(addItem(sections, 9)).toBe(sections);
  });

  it('changes a section’s kind, leaving the same kind alone', () => {
    expect(setSectionKind(sections, 0, 'experience')[0]?.kind).toBe(
      'experience',
    );
    expect(setSectionKind(sections, 0, 'projects')).toEqual(sections);
  });

  it('stores links, keeping [] to mean none', () => {
    const one = setItemLinks(sections, 0, 1, ['a.example.com']);
    expect(one[0]?.items[1]?.links).toEqual(['a.example.com']);
    expect(one[0]?.items[0]).not.toHaveProperty('links');
    expect(setItemLinks(one, 0, 1, [])[0]?.items[1]?.links).toEqual([]);
  });

  it.each(['SUMMARY', 'Objective', 'Career Objective:', 'About me'])(
    'replaces a %s section with the accepted summary',
    (title) => {
      const old = freeze(setSectionTitle(sections, 1, title));
      const out = setSummary(old, 'New text');
      expect(titles(out)).toEqual(['A', 'Summary']);
    },
  );

  it('leaves a section that only mentions a summary', () => {
    const other = freeze(setSectionTitle(sections, 1, 'Project Summary'));
    expect(titles(setSummary(other, 'x'))).toEqual([
      'Summary',
      'A',
      'Project Summary',
    ]);
  });
});
