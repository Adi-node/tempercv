import type {
  ParsedResume,
  ProfileSection,
  RoastFinding,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { claimsMissingLink, dropFalseLinkClaims } from './links';

const item = (id: string, heading: string) => ({
  id,
  heading,
  subheading: null,
  dates: null,
  bullets: ['Built it in Python'],
});
const SECTION: ProfileSection = {
  kind: 'projects',
  title: 'PROJECTS',
  items: [
    item('projects:1', 'Inventory Tracker'),
    item('projects:2', 'Chat Server'),
  ],
};
const parse = (text: string, url: string): ParsedResume => ({
  pages: [{ number: 1, lines: [text] }],
  text,
  links: [{ url, text, page: 1 }],
  warnings: [],
});
const finding = (itemRef: string | null, reason: string): RoastFinding => ({
  check: 'analysis.projects',
  category: 'missing_information',
  severity: 'major',
  quote: 'x',
  itemRef,
  neutralReason: reason,
  fixDirection: 'Add it.',
});
const LINKED = parse('Inventory Tracker  GitHub', 'https://github.com/a/b');

describe('claimsMissingLink', () => {
  it('reads the ways a missing link gets worded', () => {
    for (const reason of [
      'The project lacks any link to a repository or live demo.',
      'No GitHub repository is provided.',
      'A demo link is missing.',
      'This entry is without a URL.',
    ]) {
      expect(claimsMissingLink(reason), reason).toBe(true);
    }
    expect(claimsMissingLink('The bullet states no result.')).toBe(false);
  });
});

describe('dropFalseLinkClaims', () => {
  const claim = 'The project lacks a repository link.';
  const run = (findings: RoastFinding[], p = LINKED) =>
    dropFalseLinkClaims(findings, SECTION, p, null);

  it('drops the claim for the linked item only', () => {
    const kept = run([
      finding('projects:1', claim),
      finding('projects:2', claim),
    ]);
    expect(kept.map((f) => f.itemRef)).toEqual(['projects:2']);
  });

  it('keeps other findings, and section-wide claims while one item is bare', () => {
    expect(run([finding('projects:1', 'No result is stated.')])).toHaveLength(
      1,
    );
    expect(run([finding(null, claim)])).toHaveLength(1);
  });

  it('ignores mail links and resumes with no links', () => {
    const mail = parse('Inventory Tracker', 'mailto:a@b.com');
    expect(run([finding('projects:1', claim)], mail)).toHaveLength(1);
  });

  it('counts a link label below the bullets as that item’s link', () => {
    const lines = [
      'PROJECTS',
      'Inventory Tracker',
      'Built it in Python',
      'Live',
      'Chat Server',
      'Built it in Python',
    ];
    const below: ParsedResume = {
      ...parse('Live', 'https://a.example.com'),
      pages: [{ number: 1, lines }],
    };
    const kept = dropFalseLinkClaims(
      [finding('projects:1', claim), finding('projects:2', claim)],
      SECTION,
      below,
      null,
    );
    expect(kept.map((f) => f.itemRef)).toEqual(['projects:2']);
  });
});
