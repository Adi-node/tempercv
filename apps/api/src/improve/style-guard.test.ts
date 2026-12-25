import { describe, expect, it } from 'vitest';
import {
  findBannedWords,
  isTrivialRewrite,
  repeatedStart,
} from './style-guard';

describe('findBannedWords', () => {
  it.each([
    ['Leveraged Redis', 'leverage'],
    ['Leveraging Redis', 'leverage'],
    ['Utilized Redis', 'utilize'],
    ['Utilising Redis', 'utilize'],
    ['Spearheaded the launch', 'spearhead'],
    ['Orchestrated a team effort', 'orchestrate'],
    ['Revolutionized onboarding', 'revolutionize'],
    ['Synergized two teams', 'synergize'],
    ['Harnessed React', 'harness'],
    ['Harness the power of AI', 'harness'],
    ['Pioneered a new flow', 'pioneer'],
    ['Championed testing', 'champion'],
    ['Empowering students', 'empower'],
    ['Facilitated meetings', 'facilitate'],
    ['Elevated the user experience', 'elevate'],
    ['Seamlessly synced data', 'seamless'],
    ['Used cutting edge tools', 'cutting-edge'],
    ['A state-of-the-art model', 'state-of-the-art'],
    ['Built a **robust** API', 'robust'],
    ['Was instrumental in the release', 'instrumental in'],
  ])('flags %s', (text, entry) => {
    expect(findBannedWords(text)).toEqual([entry]);
  });

  it('keeps the roast buzzwords, once each, in list order', () => {
    expect(
      findBannedWords(
        'Seamlessly leveraged and leveraged innovative, passionate work',
      ),
    ).toEqual(['passionate', 'innovative', 'leverage', 'seamless']);
  });

  it.each([
    'Wrote a test harness and two test harnesses in Jest',
    'Solved 200 dynamic programming problems on a dedicated server',
    'Set up container orchestration with a Kubernetes orchestrator',
    'Orchestrated 5 Docker containers with Compose',
    'Cut CPU utilization and GPU utilisation by [X %]',
    'Applied robust regression and a robust scaler',
    'Fixed an elevated privileges bug',
    'Hackathon champion; IEEE Pioneer award',
    'Served [X users] for [NAME] at [LINK]',
    'Modelled leverage ratios for a leveraged buyout',
    'Designed a wiring harnessing jig',
    'Built a REST API with Express',
  ])('leaves %s alone', (text) => {
    expect(findBannedWords(text)).toEqual([]);
  });
});

describe('repeatedStart', () => {
  const original = 'Worked on the login page';
  const siblings = [original, '- **Built** the dashboard', 'Tested the API'];

  it('reports a changed opening word a sibling already uses', () => {
    expect(
      repeatedStart({
        original,
        suggestion: '**built** the login page',
        siblings,
      }),
    ).toBe('built');
  });

  it('allows a new opening word', () => {
    expect(
      repeatedStart({ original, suggestion: 'Coded the login', siblings }),
    ).toBeNull();
  });

  it("never faults the student's own opening word", () => {
    expect(
      repeatedStart({
        original: 'Built the login page',
        suggestion: '• Built a login page in React',
        siblings: ['Built the login page', 'Built the dashboard'],
      }),
    ).toBeNull();
  });

  it('does not count the original as a sibling', () => {
    expect(
      repeatedStart({
        original,
        suggestion: 'Coded the login page',
        siblings: [original],
      }),
    ).toBeNull();
  });
});

describe('isTrivialRewrite', () => {
  it.each([
    ['Built the API', 'Built an API.'],
    ['Built  a **REST** API.', 'Built REST API'],
    ['The tool ranks resumes', 'A tool ranks resumes'],
    ['Wrote tests with Vitest.', 'Wrote tests using Vitest.'],
  ])('%s -> %s is trivial', (a, b) => {
    expect(isTrivialRewrite(a, b)).toBe(true);
  });

  it.each([
    ['Used C++', 'Used C'],
    ['Used javascript', 'Used JavaScript'],
    ['Scored 1.5', 'Scored 15'],
    ['Served users', 'Served [X users]'],
    ['Executed Plan A in March', 'Executed Plan in March'],
    ['Got grade A', 'Got grade'],
    ['Compared options a, b', 'Compared options, b'],
    ['Wrote for The Hindu', 'Wrote for Hindu'],
    ['Built API, tests', 'Built API tests'],
    ['Built API', 'Developed API'],
    ['Added the the cache', 'Added the cache'],
    ['Built a a parser', 'Built a parser'],
    ['Wrote **The** the docs', 'Wrote the docs'],
  ])('%s -> %s is a real change', (a, b) => {
    expect(isTrivialRewrite(a, b)).toBe(false);
  });
});
