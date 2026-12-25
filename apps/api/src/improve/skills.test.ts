import type {
  EvidenceItem,
  ProfileItem,
  ProfileSection,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { cleanupSkills } from './skills';

const item = (
  id: string,
  heading: string | null,
  bullets: string[] = [],
): ProfileItem => ({
  id,
  heading,
  subheading: null,
  dates: null,
  bullets,
});

const skills = (...items: ProfileItem[]): ProfileSection => ({
  kind: 'skills',
  title: 'Technical Skills',
  items,
});

const projects = (...bullets: string[]): ProfileSection => ({
  kind: 'projects',
  title: 'Projects',
  items: [item('projects:1', 'App', bullets)],
});

/** Cleans one skills section and checks a second run changes nothing. */
function clean(...items: ProfileItem[]) {
  const [result] = cleanupSkills([skills(...items)], []);
  if (result === undefined) return { items, changes: [] as string[] };
  const again = cleanupSkills([result.after], []);
  expect(again[0]?.changes ?? []).toEqual([]);
  expect(again[0]?.after ?? result.after).toEqual(result.after);
  return { items: result.after.items, changes: result.changes };
}

const bulletsOf = (...bullets: string[]) =>
  clean(item('skills:1', 'Stack', bullets)).items[0]?.bullets;

describe('cleanupSkills duplicates', () => {
  it('merges alias spellings and keeps the first one', () => {
    const result = clean(
      item('skills:1', 'Stack', [
        'JS, Postgres, node, JavaScript, PostgreSQL, Node.js, Git, git.',
      ]),
    );
    expect(result.items[0]?.bullets).toEqual(['JS, Postgres, node, Git.']);
    expect(result.changes).toContain(
      'Removed "JavaScript": already listed as "JS".',
    );
    expect(result.changes).toContain('Removed a repeated "git".');
  });

  it('does not merge different skills', () => {
    const line = 'Java, JavaScript, C, C++, C#, React, React Native';
    expect(bulletsOf(line)).toEqual([line]);
  });

  it('keeps notes and never splits inside brackets', () => {
    expect(
      bulletsOf('Python, AWS (EC2, S3), Python (basic), Amazon Web Services'),
    ).toEqual(['AWS (EC2, S3), Python (basic)']);
    expect(bulletsOf('AWS (EC2), AWS (S3)')).toEqual(['AWS (EC2), AWS (S3)']);
  });

  it('moves a label to the next skill and removes emptied lines', () => {
    const result = clean(
      item('skills:1', null, [
        'Languages: Python, SQL',
        'Databases: SQL, Redis | Tools: redis, Git',
        'Other: python',
      ]),
    );
    expect(result.items[0]?.bullets).toEqual([
      'Languages: Python, SQL',
      'Databases: Redis | Tools: Git',
    ]);
  });

  it('removes an item left with nothing', () => {
    const result = clean(
      item('skills:1', 'Languages', ['Go']),
      item('skills:2', 'Also', ['Golang']),
    );
    expect(result.items.map((i) => i.id)).toEqual(['skills:1']);
  });

  it.each([
    'I have used Python and Python in many large university projects',
    'Familiar with Git, Git',
    'Python: advanced, Java: advanced',
    'GitHub [LINK], GitHub',
    'Python (basic, Python',
    'Built tools. Python, Python',
  ])('leaves an unsafe line alone: %s', (line) => {
    expect(bulletsOf(line)).toEqual([line]);
  });
});

describe('cleanupSkills grouping', () => {
  it('groups an uncategorised section with unique ids', () => {
    const result = clean(
      item('skills:1', null, [
        'Python, React, MongoDB, Git, HTML/CSS, Teamwork',
      ]),
    );
    expect(result.items.map((i) => [i.heading, i.bullets[0]])).toEqual([
      ['Languages', 'Python, HTML/CSS'],
      ['Frameworks & Libraries', 'React'],
      ['Databases', 'MongoDB'],
      ['Tools & Platforms', 'Git'],
      ['Other', 'Teamwork'],
    ]);
    expect(new Set(result.items.map((i) => i.id)).size).toBe(5);
    expect(result.items[0]?.id).toBe('skills:1');
  });

  it('groups one-skill-per-item sections', () => {
    const result = clean(
      item('skills:1', 'Python'),
      item('skills:2', 'Java'),
      item('skills:3', 'Docker'),
    );
    expect(result.items).toEqual([
      item('skills:1', 'Languages', ['Python, Java']),
      item('skills:2', 'Tools & Platforms', ['Docker']),
    ]);
  });

  it('adds loose skills to a category of the same name', () => {
    const result = clean(
      item('skills:1', 'Languages', ['Python']),
      item('skills:2', null, ['Java, Rust, Docker']),
    );
    expect(result.items).toEqual([
      item('skills:1', 'Languages', ['Python, Java, Rust']),
      item('skills:2', 'Tools & Platforms', ['Docker']),
    ]);
  });

  it('leaves categorised and unknown sections as they are', () => {
    const categorised = [
      item('skills:1', 'Languages', ['Python, Docker']),
      item('skills:2', 'Tools: Java, Git'),
      item('skills:3', null, ['Databases: React']),
    ];
    expect(clean(...categorised).changes).toEqual([]);
    const unknown = item('skills:1', null, ['Teamwork, Writing, Chess']);
    expect(clean(unknown).changes).toEqual([]);
  });
});

describe('cleanupSkills unproven', () => {
  const repo: EvidenceItem = {
    source: 'github',
    kind: 'repo',
    data: {
      owner: 'someone',
      name: 'thing',
      htmlUrl: 'https://example.com/thing',
      lastCommit: null,
      description: null,
      primaryLanguage: 'Rust',
      languages: [],
      stars: 0,
      forks: 0,
      isFork: false,
      isArchived: false,
      commitCount: 1,
      hasReadme: true,
      pushedAt: null,
    },
  } as EvidenceItem;

  it('flags skills nothing shows, without removing them', () => {
    const sections = [
      projects('Built an API with JavaScript and Docker'),
      skills(item('skills:1', 'Stack', ['JS, Docker, Rust, Haskell'])),
    ];
    const [result] = cleanupSkills(sections, []);
    expect(result).toMatchObject({
      section: 1,
      changes: [],
      unproven: ['Rust', 'Haskell'],
    });
    expect(result?.before).toBe(sections[1]);
    expect(result?.after).toEqual(sections[1]);
    expect(cleanupSkills(sections, [repo])[0]?.unproven).toEqual(['Haskell']);
  });

  it('returns nothing for a clean section and skips hidden ones', () => {
    const shown = skills(item('skills:1', 'Stack', ['Docker']));
    expect(cleanupSkills([projects('Used Docker'), shown], [])).toEqual([]);
    const hidden = { ...skills(item('skills:2', 'S', ['Git'])), hidden: true };
    expect(cleanupSkills([hidden], [])).toEqual([]);
  });
});
