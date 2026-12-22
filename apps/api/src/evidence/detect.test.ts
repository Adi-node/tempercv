import type { ParsedLink, ParsedResume } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { detectEvidenceTargets, MAX_TARGETS_PER_SOURCE } from './detect';

function parsedOf(
  text: string,
  links: Array<[string, string | null]> = [],
): ParsedResume {
  const parsedLinks: ParsedLink[] = links.map(([url, linkText]) => ({
    url,
    text: linkText,
    page: 1,
  }));
  return {
    pages: [{ number: 1, lines: text.split('\n') }],
    text,
    links: parsedLinks,
    warnings: [],
  };
}

describe('detectEvidenceTargets', () => {
  it('finds all three platforms from annotation links', () => {
    const targets = detectEvidenceTargets(
      parsedOf('Name\nSample Student', [
        ['https://github.com/sample-student', 'GitHub'],
        ['https://leetcode.com/sample-student', 'LeetCode'],
        ['https://codeforces.com/profile/sample-student', 'Codeforces'],
        ['https://linkedin.com/in/sample-student', 'LinkedIn'],
      ]),
    );
    expect(targets).toEqual({
      github: ['sample-student'],
      leetcode: ['sample-student'],
      codeforces: ['sample-student'],
    });
  });

  it('reads plain-text URLs, including scheme-less and trailing punctuation', () => {
    const targets = detectEvidenceTargets(
      parsedOf(
        'Find me at github.com/annadev and leetcode.com/annadev, ' +
          'plus codeforces.com/profile/annadev.',
      ),
    );
    expect(targets).toEqual({
      github: ['annadev'],
      leetcode: ['annadev'],
      codeforces: ['annadev'],
    });
  });

  it('annotation links come first and dedupe against the text', () => {
    const targets = detectEvidenceTargets(
      parsedOf('github.com/sample-student on the contact line too.', [
        ['https://github.com/Sample-Student', 'GitHub'],
      ]),
    );
    // GitHub usernames are case-insensitive: one target, lowercase.
    expect(targets.github).toEqual(['sample-student']);
    expect(targets.github).toHaveLength(1);
  });

  it('a repo link yields the owner, whose profile fetch covers their repos', () => {
    const targets = detectEvidenceTargets(
      parsedOf('Project', [
        ['https://github.com/annadev/resume-roaster', 'repo'],
      ]),
    );
    expect(targets.github).toEqual(['annadev']);
  });

  it('ignores site chrome and other platforms entirely', () => {
    const targets = detectEvidenceTargets(
      parsedOf('Links', [
        ['https://github.com/topics/python', 'topics'],
        ['https://github.com/about', 'about'],
        ['https://leetcode.com/problems/two-sum', 'problem'],
        ['https://codeforces.com/contest/123', 'contest'],
        ['https://codeforces.com/profiles/annadev', 'wrong shape'],
        ['https://www.github.com/annadev', 'www host'],
      ]),
    );
    expect(targets.github).toEqual(['annadev']);
    expect(targets.leetcode).toEqual([]);
    expect(targets.codeforces).toEqual([]);
  });

  it('keeps Codeforces handles case-sensitively', () => {
    const targets = detectEvidenceTargets(
      parsedOf('CF', [
        ['https://codeforces.com/profile/Tourist', 'CF'],
        ['https://codeforces.com/profile/tourist', 'CF again'],
      ]),
    );
    expect(targets.codeforces).toEqual(['Tourist', 'tourist']);
  });

  it('dedupes LeetCode case-insensitively, keeping the first spelling', () => {
    const targets = detectEvidenceTargets(
      parsedOf('LC', [
        ['https://leetcode.com/AnnaDev', 'LC'],
        ['https://leetcode.com/annadev', 'LC again'],
      ]),
    );
    expect(targets.leetcode).toEqual(['AnnaDev']);
  });

  // P1.8 review: leetcode.com/u/<handle> is the canonical modern profile
  // shape (verified live, 2026-12) — a resume printing only that shape
  // must not silently lose its LeetCode evidence.
  it('detects the modern /u/ profile shape, from links and text', () => {
    const targets = detectEvidenceTargets(
      parsedOf('LC', [['https://leetcode.com/u/annadev/', 'LC']]),
    );
    expect(targets.leetcode).toEqual(['annadev']);

    const fromText = detectEvidenceTargets(
      parsedOf('solve with me at leetcode.com/u/annadev'),
    );
    expect(fromText.leetcode).toEqual(['annadev']);
  });

  it('does not treat reserved words under /u/ as handles', () => {
    const targets = detectEvidenceTargets(
      parsedOf('LC', [['https://leetcode.com/u/studyplan', 'LC']]),
    );
    expect(targets.leetcode).toEqual([]);
  });

  it('caps targets per source in first-seen order', () => {
    const targets = detectEvidenceTargets(
      parsedOf(
        'github.com/u1 github.com/u2 github.com/u3 github.com/u4 github.com/u5 github.com/u6',
      ),
    );
    expect(targets.github).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);
    expect(targets.github).toHaveLength(MAX_TARGETS_PER_SOURCE);
  });

  it('returns empty lists for a resume with no platform links', () => {
    const targets = detectEvidenceTargets(
      parsedOf('Just words, no links. email me at jane@example.com', [
        ['https://example.com/portfolio', 'portfolio'],
      ]),
    );
    expect(targets).toEqual({ github: [], leetcode: [], codeforces: [] });
  });

  it('drops mailto and tel pseudo-URLs the text detectors catch', () => {
    const targets = detectEvidenceTargets(
      parsedOf('mailto:jane@example.com tel:+15551234567'),
    );
    expect(targets).toEqual({ github: [], leetcode: [], codeforces: [] });
  });

  it('survives a completely empty parse', () => {
    const targets = detectEvidenceTargets({
      pages: [{ number: 1, lines: [] }],
      text: '',
      links: [],
      warnings: [],
    });
    expect(targets).toEqual({ github: [], leetcode: [], codeforces: [] });
  });
});
