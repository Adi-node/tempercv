import { describe, expect, it } from 'vitest';
import { exportPlaceholders } from './export';
import type { Contact, ProfileItem, ProfileSection } from './profile';

const contact = (over: Partial<Contact> = {}): Contact => ({
  name: 'Sample Person',
  email: null,
  phone: null,
  links: [],
  ...over,
});

const item = (over: Partial<ProfileItem> = {}): ProfileItem => ({
  id: 'item',
  heading: null,
  subheading: null,
  dates: null,
  bullets: [],
  ...over,
});

const section = (
  items: ProfileItem[],
  over: Partial<ProfileSection> = {},
): ProfileSection => ({
  kind: 'projects',
  title: 'Projects',
  items,
  ...over,
});

const bullets = (...list: string[]) => [section([item({ bullets: list })])];

describe('exportPlaceholders', () => {
  it('returns nothing for a finished resume', () => {
    expect(
      exportPlaceholders(bullets('Built an Xcode plugin [v2]'), contact()),
    ).toEqual([]);
  });

  it('lists each placeholder once, in order of appearance', () => {
    expect(
      exportPlaceholders(
        bullets('Served [X users] at [PHONE]', 'Cut [X%] of [X users]'),
        contact(),
      ),
    ).toEqual(['[X users]', '[PHONE]', '[X%]']);
  });

  it('finds placeholders that bold markers split into tags', () => {
    expect(
      exportPlaceholders(
        bullets('**[X users]** and [X **daily** visits] by [**EMAIL**]'),
        contact(),
      ),
    ).toEqual(['[X users]', '[X daily visits]', '[EMAIL]']);
  });

  it('looks at every text field', () => {
    const sections = [
      section(
        [
          item({
            heading: 'Tool [X a]',
            subheading: '[X b]',
            dates: '[X c]',
            bullets: ['Tools: [X d]'],
          }),
        ],
        { title: 'Work [X e]' },
      ),
      section([item({ heading: 'Languages: [X f]' })], { kind: 'skills' }),
    ];
    expect(exportPlaceholders(sections, contact())).toEqual([
      '[X e]',
      '[X a]',
      '[X c]',
      '[X b]',
      '[X d]',
      '[X f]',
    ]);
  });

  it('reads escaped characters as printed', () => {
    expect(
      exportPlaceholders(bullets('Cut [X <5 & >1 ms]'), contact()),
    ).toEqual(['[X <5 & >1 ms]']);
  });

  it('does not join text from separate lines into a placeholder', () => {
    expect(
      exportPlaceholders(bullets('ends with [X', 'users] here'), contact()),
    ).toEqual([]);
  });

  it('skips hidden sections', () => {
    const hidden = section([item({ bullets: ['[X users]'] })], {
      hidden: true,
    });
    expect(exportPlaceholders([hidden], contact())).toEqual([]);
  });

  it('reports [NAME] only when the name is unknown', () => {
    const sections = bullets('Site of [NAME]');
    expect(exportPlaceholders(sections, contact())).toEqual([]);
    expect(exportPlaceholders(sections, contact({ name: null }))).toEqual([
      '[NAME]',
    ]);
  });

  it('does not report a [LINK] that a claimed item link fills', () => {
    const sections = [section([item({ heading: 'Widget Tracker | [LINK]' })])];
    const links = [
      {
        label: 'Widget Tracker',
        url: 'https://github.com/sample/widget-tracker',
      },
    ];
    expect(exportPlaceholders(sections, contact({ links }))).toEqual([]);
    expect(exportPlaceholders(sections, contact())).toEqual(['[LINK]']);
  });

  it('checks the contact header', () => {
    expect(
      exportPlaceholders([], contact({ phone: '[PHONE]', email: '[EMAIL]' })),
    ).toEqual(['[PHONE]', '[EMAIL]']);
  });
});
