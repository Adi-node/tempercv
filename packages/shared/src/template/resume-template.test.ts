import { describe, expect, it } from 'vitest';
import type {
  Contact,
  ProfileItem,
  ProfileSection,
  ProfileSectionKind,
} from '../profile';
import {
  RESUME_PAGE,
  renderResumeHtml,
  withItemLinks,
} from './resume-template';

const item = (over: Partial<ProfileItem> = {}): ProfileItem => ({
  id: 'i1',
  heading: null,
  subheading: null,
  dates: null,
  bullets: [],
  ...over,
});

const section = (
  kind: ProfileSectionKind,
  items: ProfileItem[],
  over: Partial<ProfileSection> = {},
): ProfileSection => ({ kind, title: kind, items, ...over });

const contact = (over: Partial<Contact> = {}): Contact => ({
  name: 'Test Person',
  email: null,
  phone: null,
  links: [],
  ...over,
});

const render = (
  sections: ProfileSection[],
  c: Contact = contact(),
  mark = false,
): string => renderResumeHtml(sections, c, { markPlaceholders: mark });

const body = (html: string): string => html.slice(html.indexOf('<body>'));
const header = (html: string): string =>
  html.slice(html.indexOf('<header>'), html.indexOf('</header>'));

describe('renderResumeHtml document', () => {
  it('is a self-contained letter page', () => {
    const html = render([]);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('@page { size: letter; margin: 20px; }');
    expect(html).not.toMatch(/<script|<link|@import|url\(|src=/i);
    expect(RESUME_PAGE).toEqual({ width: 816, height: 1056, margin: 20 });
  });

  it('escapes all user text', () => {
    const bad = `<img src=x onerror="a('b')">&`;
    const html = render(
      [
        section(
          'projects',
          [
            item({
              heading: bad,
              subheading: bad,
              dates: bad,
              bullets: [bad, `Tools: ${bad}`],
            }),
          ],
          { title: bad },
        ),
        section('skills', [item({ heading: `${bad}: ${bad}` })]),
      ],
      contact({ name: bad, email: bad, phone: bad }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain(
      '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;',
    );
  });

  it('never links an unsafe scheme', () => {
    const html = render(
      [section('projects', [item({ heading: 'Widget App' })])],
      contact({
        links: [
          { label: 'Widget App', url: 'javascript:alert(1)' },
          { label: null, url: 'data:text/html,x' },
        ],
      }),
    );
    expect(html).not.toMatch(/javascript:|data:text/);
  });

  it('prints no name, and no blank fields, when absent', () => {
    const html = render(
      [section('experience', [item({ heading: '  ', bullets: [' ', ''] })])],
      contact({ name: null }),
    );
    expect(html).not.toContain('<h1>');
    expect(html).not.toContain('class="item"');
    expect(html).not.toContain('<li>');
  });

  it('links phone and email', () => {
    const html = render(
      [],
      contact({ email: 'a@example.com', phone: '+1 (000) 000-0000' }),
    );
    expect(header(html)).toContain('href="mailto:a@example.com"');
    expect(header(html)).toContain('href="tel:+10000000000"');
    expect(header(html)).toContain('aria-hidden="true"');
  });

  it('leaves hidden sections out', () => {
    const html = render([
      section('projects', [item({ heading: 'Secret thing' })], {
        hidden: true,
      }),
    ]);
    expect(html).not.toContain('Secret thing');
  });
});

describe('entries', () => {
  it('splits the title row and keeps dates and subheading', () => {
    const html = render([
      section('experience', [
        item({
          heading: 'Intern | Example Co | Remote',
          dates: '2025',
          subheading: 'Backend team',
        }),
      ]),
    ]);
    expect(html).toContain('<strong>Intern</strong> | Example Co | Remote');
    expect(html).toContain('<div class="dates">2025</div>');
    expect(html).toContain('<div class="sub">Backend team</div>');
  });

  it('turns bold markers into strong, keeping unpaired ones', () => {
    const html = render([
      section('experience', [item({ bullets: ['Cut **40%** of a ** b'] })]),
    ]);
    expect(html).toContain('<li>Cut <strong>40%</strong> of a ** b</li>');
  });

  it('prints tech lines outside the list, in order', () => {
    const html = render([
      section('projects', [
        item({
          bullets: [
            'one',
            'Technologies used: Go, SQL',
            '**Tools:** Git',
            'two',
          ],
        }),
      ]),
    ]);
    expect(html).toContain(
      '<ul><li>one</li></ul><p class="tech"><strong>Technologies used:</strong> Go, SQL</p><p class="tech"><strong>Tools:</strong> Git</p><ul><li>two</li></ul>',
    );
  });

  it('renders every shape of skills item without dropping data', () => {
    const html = render([
      section('skills', [
        item({ heading: 'Languages', bullets: ['Go', 'C'], dates: '2024' }),
        item({ heading: '**Databases:** Postgres: 16' }),
        item({ bullets: ['Loose skill'] }),
        item({ heading: 'Plain line' }),
      ]),
    ]);
    expect(html).toContain(
      '<div class="label">Languages :</div><div class="values">Go, C, 2024</div>',
    );
    expect(html).toContain(
      '<div class="label">Databases :</div><div class="values">Postgres: 16</div>',
    );
    expect(html).toContain('<ul><li>Loose skill</li></ul>');
    expect(html).toContain('<div>Plain line</div>');
  });

  it('groups heading-only awards into one regular-weight list', () => {
    for (const kind of ['awards', 'certifications', 'other'] as const) {
      const html = body(
        render([
          section(kind, [
            item({ heading: 'First prize' }),
            item({ heading: 'Second prize' }),
            item({ heading: 'Dated prize', dates: '2023' }),
          ]),
        ]),
      );
      expect(html).toContain(
        '<ul><li>First prize</li><li>Second prize</li></ul>',
      );
      expect(html).toContain('<strong>Dated prize</strong>');
    }
  });
});

describe('placeholders', () => {
  const sections = [
    section('other', [item({ bullets: ['[NAME] at [EMAIL] [PHONE] [LINK]'] })]),
  ];
  const full = contact({ email: 'a@example.com', phone: '000 000 0000' });

  it('fills only the name', () => {
    expect(body(render(sections, full))).toContain(
      '<li>Test Person at [EMAIL] [PHONE] [LINK]</li>',
    );
  });

  it('marks what remains only when asked', () => {
    expect(render(sections, full, true)).toContain(
      '<li>Test Person at <mark>[EMAIL]</mark> <mark>[PHONE]</mark> <mark>[LINK]</mark></li>',
    );
    expect(render(sections, contact({ name: null }), true)).toContain(
      '<mark>[NAME]</mark>',
    );
    expect(render(sections, full)).not.toContain('<mark>');
  });
});

describe('links', () => {
  const repo = 'https://github.com/someone/widget';
  const demo = 'https://widget.example.com/app';
  const links = [
    { label: null, url: 'https://github.com/someone' },
    { label: 'x', url: 'https://www.linkedin.com/in/someone/' },
    { label: null, url: 'https://leetcode.com/u/someone' },
    { label: null, url: 'https://codeforces.com/profile/someone' },
    { label: null, url: 'https://someone.github.io/' },
    { label: 'Widget App | GitHub | Live', url: repo },
    { label: 'Widget App | GitHub | Live', url: demo },
    { label: 'Deleted Project | GitHub', url: `${repo}-old` },
    { label: null, url: 'https://example.com/some/page' },
    { label: 'Test Person | site', url: 'https://example.org/me' },
    { label: 'a@example.com | blog', url: 'https://example.net/blog' },
    { label: null, url: 'mailto:a@example.com' },
    { label: null, url: 'https://github.com/someone' },
  ];
  const project = section('projects', [
    item({ heading: '**Widget App** | GitHub | Live' }),
  ]);

  it('puts item links on the heading segments', () => {
    const html = body(render([project], contact({ links })));
    expect(html).toContain(
      `<strong><strong>Widget App</strong></strong> | <a href="${repo}">GitHub</a> | <a href="${demo}">Live</a>`,
    );
  });

  it('keeps only header links in the header, by short label', () => {
    const head = header(render([project], contact({ links })));
    const found = [...head.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map(
      (m) => [m[1], m[2]],
    );
    expect(found).toEqual([
      ['https://github.com/someone', 'GitHub'],
      ['https://www.linkedin.com/in/someone/', 'LinkedIn'],
      ['https://leetcode.com/u/someone', 'LeetCode'],
      ['https://codeforces.com/profile/someone', 'Codeforces'],
      ['https://someone.github.io/', 'Portfolio'],
      ['https://example.org/me', 'Portfolio'],
      ['https://example.net/blog', 'Portfolio'],
    ]);
  });

  it('never moves a hidden project link into the header', () => {
    const html = render([{ ...project, hidden: true }], contact({ links }));
    expect(html).not.toContain(repo);
    expect(html).not.toContain(demo);
  });

  it('links the title when no segment takes the link, adding no words', () => {
    const html = render(
      [section('projects', [item({ heading: 'Widget App | Go' })])],
      contact({ links: [{ label: 'Widget-App repo', url: repo }] }),
    );
    expect(html).toContain(
      `<strong><a href="${repo}">Widget App</a></strong> | Go</div>`,
    );
  });

  it('claims a link once, and not for short titles', () => {
    const html = render(
      [
        section('projects', [
          item({ heading: 'App' }),
          item({ heading: 'Widget App' }),
          item({ heading: 'Widget App' }),
        ]),
      ],
      contact({ links: [{ label: 'Widget App', url: repo }] }),
    );
    expect(html.split(`href="${repo}"`)).toHaveLength(2);
  });

  it('fills a heading [LINK] only from a claimed link', () => {
    const sections = [
      section('projects', [item({ heading: 'Widget App | [LINK]' })]),
    ];
    expect(
      render(
        sections,
        contact({ links: [{ label: 'Widget App', url: demo }] }),
      ),
    ).toContain(`| <a href="${demo}">Portfolio</a>`);
    expect(render(sections)).toContain('| [LINK]');
  });
});

describe('entry links (P3.9)', () => {
  const REPO = 'https://github.com/test-person/widget';
  const SITE = 'https://widget.example.com/';
  const project = (over: Partial<ProfileItem> = {}) =>
    item({ heading: 'Widget App', bullets: ['Made a widget'], ...over });
  const sections = (over: Partial<ProfileItem> = {}) => [
    section('projects', [project(over)]),
  ];
  const linked = (label: string | null, url: string) =>
    contact({ links: [{ label, url }] });
  const stored = (s: ProfileSection[], c: Contact) =>
    withItemLinks(s, c)[0]?.items[0]?.links;

  it('writes a matched link onto its entry, and changes nothing else', () => {
    const c = linked('Widget App', REPO);
    expect(stored(sections(), c)).toEqual([REPO]);
    const plain = sections();
    expect(withItemLinks(plain, contact())[0]?.items[0]).toBe(
      plain[0]?.items[0],
    );
    const removed = sections({ links: [] });
    expect(withItemLinks(removed, c)[0]?.items[0]).toBe(removed[0]?.items[0]);
  });

  it('claims a "Source: GitHub" line under the heading', () => {
    const s = sections({ subheading: 'Source: GitHub' });
    const c = linked('Source: GitHub', REPO);
    expect(stored(s, c)).toEqual([REPO]);
    expect(header(render(s, c))).not.toContain(REPO);
    expect(body(render(s, c))).toContain(`href="${REPO}"`);
  });

  it('keeps the link when the heading is renamed', () => {
    const c = linked('Widget App', REPO);
    const [saved] = withItemLinks(sections(), c) as [ProfileSection];
    const renamed = [
      {
        ...saved,
        items: [{ ...(saved.items[0] as ProfileItem), heading: 'Gadget' }],
      },
    ];
    expect(body(render(renamed, c))).toContain(`href="${REPO}"`);
  });

  it('[] means no link, and none is matched again', () => {
    const c = linked('Widget App', REPO);
    expect(render(sections({ links: [] }), c)).not.toContain(REPO);
  });

  it('adds https to a typed address and ignores what is no web link', () => {
    const html = render(
      sections({
        links: [
          ' widget.example.com ',
          'javascript:alert(1)',
          'mailto:a@example.com',
          'not a url',
          'nodot',
          '',
        ],
      }),
    );
    expect(body(html).match(/href="[^"]*"/g)).toEqual([`href="${SITE}"`]);
  });

  it('prints a link no heading segment names after the heading', () => {
    const html = render(sections({ links: [SITE, REPO] }));
    expect(body(html)).toContain(`<a href="${REPO}">GitHub</a>`);
    expect(body(html)).toContain(`href="${SITE}"`);
  });

  it('prints no heading for a section with nothing in it', () => {
    const html = render([
      section('projects', [], { title: 'NOITEMS' }),
      section('experience', [item({ bullets: [''] })], { title: 'BLANK' }),
    ]);
    expect(body(html)).not.toMatch(/<h2>|NOITEMS|BLANK/);
  });
});
