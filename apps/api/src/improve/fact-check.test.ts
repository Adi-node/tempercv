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
    ['Led three developers', ['team of 3']],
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
