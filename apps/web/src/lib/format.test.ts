import type { EvidenceStatus } from '@tempercv/shared';
import { describe, expect, test } from 'vitest';
import {
  allEvidenceTerminal,
  evidenceStateLabel,
  formatCount,
  formatRelativeTime,
  hostOf,
  languageColor,
} from './format';

function status(
  github: EvidenceStatus['github']['state'],
  leetcode: EvidenceStatus['leetcode']['state'],
  codeforces: EvidenceStatus['codeforces']['state'],
): EvidenceStatus {
  return {
    github: { state: github, message: null },
    leetcode: { state: leetcode, message: null },
    codeforces: { state: codeforces, message: null },
  };
}

describe('allEvidenceTerminal', () => {
  test('null status (pre-pipeline resume) is terminal', () => {
    expect(allEvidenceTerminal(null)).toBe(true);
  });

  test('all done is terminal', () => {
    expect(allEvidenceTerminal(status('done', 'done', 'done'))).toBe(true);
  });

  test('mixed terminal states are terminal', () => {
    expect(allEvidenceTerminal(status('failed', 'skipped', 'done'))).toBe(true);
  });

  test('any non-terminal source keeps the stream open', () => {
    expect(allEvidenceTerminal(status('fetching', 'done', 'done'))).toBe(false);
    expect(allEvidenceTerminal(status('done', 'pending', 'skipped'))).toBe(
      false,
    );
  });
});

describe('evidenceStateLabel', () => {
  test('every state has a human label', () => {
    expect(evidenceStateLabel('pending')).toBe('Waiting to fetch…');
    expect(evidenceStateLabel('fetching')).toBe('Fetching…');
    expect(evidenceStateLabel('done')).toBe('Done');
    expect(evidenceStateLabel('failed')).toBe('Could not check');
    expect(evidenceStateLabel('skipped')).toBe('No link found, skipped');
  });
});

describe('formatCount', () => {
  test('groups digits', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(42)).toBe('42');
    expect(formatCount(1515215)).toBe('1,515,215');
  });
});

describe('formatRelativeTime', () => {
  const now = new Date('2026-12-22T12:00:00Z');

  test('just now under 45 seconds', () => {
    expect(formatRelativeTime('2026-12-22T11:59:30Z', now)).toBe('just now');
  });

  test('minutes and hours', () => {
    expect(formatRelativeTime('2026-12-22T11:58:00Z', now)).toBe(
      '2 minutes ago',
    );
    expect(formatRelativeTime('2026-12-22T09:30:00Z', now)).toBe('3 hours ago');
  });

  test('singular forms', () => {
    expect(formatRelativeTime('2026-12-22T11:59:00Z', now)).toBe(
      '1 minute ago',
    );
    expect(formatRelativeTime('2026-12-21T12:00:00Z', now)).toBe('1 day ago');
  });

  test('days, months, years', () => {
    expect(formatRelativeTime('2026-12-18T12:00:00Z', now)).toBe('4 days ago');
    expect(formatRelativeTime('2026-10-22T12:00:00Z', now)).toBe(
      '2 months ago',
    );
    expect(formatRelativeTime('2024-12-22T12:00:00Z', now)).toBe('2 years ago');
  });

  test('clock skew clamps to just now, never the future', () => {
    expect(formatRelativeTime('2026-12-22T12:05:00Z', now)).toBe('just now');
  });

  test('an unreadable timestamp stays honest', () => {
    expect(formatRelativeTime('not a date', now)).toBe('unknown');
  });
});

describe('languageColor', () => {
  test('known language uses its Linguist color', () => {
    expect(languageColor('TypeScript')).toBe('#3178c6');
  });

  test('unknown language gets the neutral dot', () => {
    expect(languageColor('Nim')).toBe('#8e7166');
  });

  test('no language means no dot', () => {
    expect(languageColor(null)).toBeNull();
  });
});

describe('hostOf', () => {
  test('extracts the host', () => {
    expect(hostOf('https://github.com/torvalds')).toBe('github.com');
  });

  test('an unparseable value passes through unchanged', () => {
    expect(hostOf('bare-text')).toBe('bare-text');
  });
});
