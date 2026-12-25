import { describe, expect, it } from 'vitest';
import { checkSuggestion, droppedNumbers } from './fact-check';

const ORIGINAL = 'Made a backend for the college app';
const FACTS = [ORIGINAL, 'REST API', 'Node.js'];

function check(
  suggestion: string,
  facts: string[] = [],
  original = ORIGINAL,
  slots: string[] = suggestion.match(/\[X(?![a-z])[^\]]*\]/g) ?? [],
) {
  return checkSuggestion({
    suggestion,
    facts: [...FACTS, ...facts],
    original,
    questions: slots.map((placeholder) => ({ placeholder, question: '?' })),
  });
}

describe('honest rewrites pass', () => {
  it.each<[string, string[]?]>([
    ['Built a REST API in Node.js serving [X users]'],
    ['Built REST APIs for the college app, cutting load time by [X%].'],
    ['Developed a Node.js backend. Designed its API for [X QPS].'],
    ['Built one of the APIs behind a one-page college app'],
    ['Built a backend to react to requests and express their status'],
    ['Served 1500 users with JavaScript', ['1,500 users']],
    ['Served 10,000 users', ['10k users']],
    ['Served 500+ users', ['500+ users']],
    ['Served 500 users', ['500+ users']],
    ['Cut latency by 40 percent', ['reduced latency 40%']],
    ['Led three developers', ['led 3 developers']],
    ['Doubled throughput', ['2x throughput']],
    ['Stored files in S3 and EC2', ['AWS S3, EC2']],
    ['Secured the API with OAuth 2.0', ['OAuth 2.0 login']],
    ['Queried PostgreSQL with SQL', ['Postgres']],
    ['Wrote services in Spring Boot', ['springboot']],
    ['Deployed on AWS', ['DynamoDB tables']],
    ['Modelled data with Prisma’s schema', ['prisma']],
  ])('%s', (suggestion, facts) => {
    expect(check(suggestion, facts)).toEqual({ ok: true, rejected: [] });
  });

  it('keeps contact tokens and existing placeholders', () => {
    const original = 'Deployed the app at [LINK] for [X users]';
    expect(
      check('Deployed it at [LINK] for [X users]', [], original, []).ok,
    ).toBe(true);
  });
});

describe('invented content is rejected', () => {
  it.each<[string, string, string[]?]>([
    ['Served 200 users', '200'],
    ['Cut load time by 40%', '40%', ['40 students']],
    ['Cut load time by forty percent', '40%'],
    ['Cut load time by 30-40%', '30%', ['40%']],
    ['Had 40 users', '40', ['40%']],
    ['Served 500+ users', '500+', ['500 users']],
    ['Served over 500 users', '500 (+)', ['500 users']],
    ['Served thousands of students', 'thousands'],
    ['Served a thousand students', 'thousand'],
    ['Led three developers', 'three'],
    ['Halved the load time', 'Halved'],
    ['Made it twice as fast', 'twice'],
    ['Made it 3x faster', '3x'],
    ['Finished in one week', 'one'],
    ['Ranked 1st in the college', '1st'],
    ['Handled [X of 500 users]', '500'],
    ['Stored files in S3', 'S3', ['AWS']],
    ['Had 3 modules', '3', ['AWS S3']],
    ['Secured it with OAuth 2.0', 'OAuth', ['2.0']],
    ['Deployed with Docker', 'Docker'],
    ['Deployed with docker', 'Docker'],
    ['Wrote it in TypeScript', 'TypeScript', ['JavaScript']],
    ['Queried a PostgreSQL store', 'PostgreSQL', ['SQL']],
    ['Modelled data with Prisma', 'Prisma'],
    ['Added gRPC endpoints', 'gRPC'],
    ['Trained models on Kubeflow', 'Kubeflow'],
    ['Used Spring Boot Kubeflow', 'Kubeflow', ['Spring Boot']],
    ['Built a NextJS frontend', 'NextJS', ['React']],
    ['Deployed on Ubuntu', 'Ubuntu', ['Linux']],
    ['Built the backend for Google', 'Google'],
    ['Built a backend with express', 'ExpressJS', ['NodeJS']],
  ])('%s', (suggestion, expected, facts) => {
    const result = check(suggestion, facts);
    expect(result.ok).toBe(false);
    expect(result.rejected).toContain(expected);
  });

  it('wants a question for every new slot and a slot for every question', () => {
    expect(check('Served [X users]', [], ORIGINAL, []).rejected).toEqual([
      '[X users] has no question',
    ]);
    expect(check('Served users', [], ORIGINAL, ['[X]']).rejected).toEqual([
      '[X] is not in the text',
    ]);
  });

  it('rejects other bracketed slots and changed contact tokens', () => {
    expect(check('Served [number] users').rejected).toContain('[number]');
    expect(check('Served [X users').rejected).toContain('[');
    expect(check('Deployed at [LINK]').rejected).toContain('[LINK]');
    expect(
      check('Deployed it', [], 'Deployed at [LINK]', []).rejected,
    ).toContain('[LINK]');
  });
});

describe('one answer per placeholder', () => {
  it('rejects a repeated slot and says why', () => {
    const result = check('Cut latency by [X%] and cost by [X%]');
    expect(result.ok).toBe(false);
    expect(result.rejected[0]).toMatch(/^\[X%\] more than once/);
  });

  it('allows distinct slots, and a repeat the student already had', () => {
    expect(check('Cut latency for [X users] by [X%]').ok).toBe(true);
    const original = 'Cut latency by [X%] and cost by [X%]';
    expect(check(original, [], original).ok).toBe(true);
  });
});

describe('numbers stay where they were', () => {
  const run = (
    suggestion: string,
    original: string,
    numberFacts: string[] = [],
    facts: string[] = [],
  ) =>
    checkSuggestion({
      suggestion,
      original,
      facts: [...facts, ...numberFacts],
      numberFacts,
      questions: [],
    });

  it('refuses a number only a sibling bullet or heading holds', () => {
    const sibling = ['Served 500 users', 'Top 10 Finalist'];
    expect(
      run('Built the app for 500 users', 'Built the app', [], sibling).rejected,
    ).toEqual(['500']);
    expect(run('Cut load by 10%', 'Cut load', [], sibling).ok).toBe(false);
  });

  it('takes a number from a repo line', () => {
    expect(
      run('Built it across 31 commits', 'Built it', ['31 commits']).ok,
    ).toBe(true);
  });

  it.each([
    ['Team of 4 members', 'Built 4 services', '4 services'],
    ['Team of 4', 'Built 4 services', '4 services'],
    ['Waited 200 ms', 'Served 200 users', '200 users'],
    ['Waited 200ms', 'Stored 200GB', '200GB gb'],
    ['Scored 2024 points', 'Served 2024 users', '2024 users'],
  ])('%s does not allow %s', (original, suggestion, rejected) => {
    expect(run(suggestion, original).rejected).toContain(rejected);
  });

  it.each([
    ['Team of 4 members', 'Worked in a 4-member team'],
    ['Team of 4 members', 'Joined four members to build it'],
    ['Built 4 services', 'Built 4 of the services'],
    ['Built 4 services', 'Built services, 4 in total'],
    ['Wrote 3 end-points', 'Added 3 endpoints'],
    ['Ran for 30 seconds', 'Ran 30s'],
    ['Had 30 to 40 users', 'Served 30-40 users'],
    ['Served 500+ users', 'Supported 500+ users'],
    ['Used OAuth 2.0', 'Added OAuth 2.0 login'],
    ['Batch of 2025', 'Is a 2025 graduate'],
  ])('%s allows %s', (original, suggestion) => {
    expect(run(suggestion, original)).toEqual({ ok: true, rejected: [] });
  });
});

describe('added claims', () => {
  it.each([
    ['Significantly improved the app', 'Significantly'],
    ['Improved the app substantially', 'substantially'],
    ['Greatly improved the app', 'Greatly'],
    ['Built a scalable backend', 'scalable'],
    ['Built a high-performance backend', 'high-performance'],
    ['Built a large-scale backend', 'large-scale'],
    ['Led the backend for the college app', 'Led'],
    ['Managed the college app', 'Managed'],
    ['Oversaw the college app', 'Oversaw'],
  ])('rejects %s', (suggestion, word) => {
    expect(check(suggestion).rejected).toContain(word);
  });

  it.each([
    ['Led the app team', 'Was team leader for the app'],
    ['Improved scalability', 'Made it scalable'],
    ['Significantly cut load', 'Significant load cut'],
  ])('keeps %s when the student wrote it', (suggestion, original) => {
    expect(check(suggestion, [], original).ok).toBe(true);
  });

  it.each([
    'Cached data, leading to faster pages',
    'Cut the lead time of the college app',
    'Blinked an LED from the college app',
    'Used a managed database for the college app',
  ])('leaves %s alone', (suggestion) => {
    expect(check(suggestion, ['LED board']).ok).toBe(true);
  });
});

describe('droppedNumbers', () => {
  const lost = droppedNumbers;

  it('names a number that became a placeholder', () => {
    expect(lost('Wrote 120 unit tests', 'Maintained [X] unit tests')).toEqual([
      '120',
    ]);
  });

  it('accepts the same number written another way', () => {
    expect(lost('Ran two services', 'Operated 2 services')).toEqual([]);
    expect(lost('Cut load time by 40 percent', 'Cut load time 40%')).toEqual(
      [],
    );
    expect(lost('Wrote tests', 'Wrote [X] tests')).toEqual([]);
  });
});

describe('claim words with number sources given', () => {
  const run = (numberFacts?: string[], original = 'Built the app') =>
    checkSuggestion({
      suggestion: 'Led the app',
      original,
      facts: [original, 'Led the app team', ...(numberFacts ?? [])],
      ...(numberFacts ? { numberFacts } : {}),
      questions: [],
    }).rejected;

  it('refuses a claim only a sibling bullet or the heading makes', () => {
    expect(run([])).toEqual(['Led']);
  });

  it('allows one the original or a repo line makes', () => {
    expect(run(['Team lead tooling'])).toEqual([]);
    expect(run([], 'Was lead of the app')).toEqual([]);
  });

  it('takes any fact when no number sources are given', () => {
    expect(run()).toEqual([]);
  });
});
