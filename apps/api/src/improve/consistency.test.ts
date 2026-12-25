import { describe, expect, it } from 'vitest';
import { acceptRevision, type ConsistencyCandidate } from './consistency';

const candidate: ConsistencyCandidate = {
  original: 'Made the API faster using Redis',
  suggestedText:
    'Built a Redis cache that cut API latency by 40% for [X users]',
  facts: [
    'PROJECTS',
    'Made the API faster using Redis',
    'Cut API latency by 40%',
    // Sibling bullets of the same entry.
    'Wrote 120 tests with Jest',
  ],
  questions: [{ placeholder: '[X users]', question: 'How many users?' }],
};
const accept = (revised: string, over: Partial<ConsistencyCandidate> = {}) =>
  acceptRevision({ ...candidate, ...over }, revised);

describe('acceptRevision', () => {
  it.each([
    'Developed a Redis cache that cut API latency by 40% for [X users]',
    'Engineered a Redis cache, reducing API latency by 40% for [X users]',
    'Builds a Redis cache that cuts API latency by 40% for [X users]',
    'Cut API latency by 40% for [X users] with a Redis cache',
  ])('accepts a rewording: %s', (revised) => {
    expect(accept(revised)).toBe(true);
  });

  it('accepts another spelling of a technology', () => {
    const over = {
      original: 'Used Postgres',
      suggestedText: 'Stored orders in Postgres',
      facts: ['Used Postgres', 'orders'],
      questions: [],
    };
    expect(accept('Stored orders in PostgreSQL', over)).toBe(true);
  });

  it.each([
    ['unchanged', candidate.suggestedText],
    ['empty', ''],
    ['blank', '   '],
    [
      'two lines',
      'Built a Redis cache\nthat cut API latency by 40% for [X users]',
    ],
    [
      'added number',
      'Built a Redis cache that cut API latency by 40% across 3 services for [X users]',
    ],
    [
      'added technology',
      'Built a Redis cache in Docker that cut API latency by 40% for [X users]',
    ],
    [
      'dropped number',
      'Built a Redis cache that cut API latency for [X users]',
    ],
    [
      'dropped technology',
      'Built a cache that cut API latency by 40% for [X users]',
    ],
    ['dropped placeholder', 'Built a Redis cache that cut API latency by 40%'],
    [
      'renamed placeholder',
      'Built a Redis cache that cut API latency by 40% for [X customers]',
    ],
    [
      'repeated placeholder',
      'Built a Redis cache for [X users] that cut API latency by 40% for [X users]',
    ],
    [
      'filled placeholder',
      'Built a Redis cache that cut API latency by 40% for 500 users',
    ],
    [
      'a sibling bullet’s fact',
      'Built a Redis cache, tested with Jest, that cut API latency by 40% for [X users]',
    ],
  ])('rejects: %s', (_, revised) => {
    expect(accept(revised)).toBe(false);
  });

  it('rejects a fact from a bullet outside the entry', () => {
    expect(
      accept(
        'Built a Redis cache for 9000 orders that cut API latency by 40% for [X users]',
      ),
    ).toBe(false);
  });

  it('keeps a count with what it counts, and claims nothing new', () => {
    const over = {
      original: 'Wrote 4 services',
      suggestedText: 'Built 4 services',
      facts: ['Wrote 4 services', 'Team of 4 members'],
      questions: [],
    };
    expect(accept('Developed 4 services', over)).toBe(true);
    expect(accept('Developed services for 4 members', over)).toBe(false);
    expect(accept('Developed 4 scalable services', over)).toBe(false);
  });

  it('keeps contact mask tokens', () => {
    const over = {
      original: 'Built the site for [NAME]',
      suggestedText: 'Built a portfolio site for [NAME]',
      facts: ['Built the site for [NAME]', 'portfolio'],
      questions: [],
    };
    expect(accept('Developed a portfolio site for [NAME]', over)).toBe(true);
    expect(accept('Developed a portfolio site', over)).toBe(false);
    expect(accept('Developed a portfolio site for [EMAIL]', over)).toBe(false);
    expect(accept('Developed a [NAME] portfolio site for [NAME]', over)).toBe(
      false,
    );
  });
});
