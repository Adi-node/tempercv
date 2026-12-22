import type {
  RoastReport,
  ToneRewriteOutput,
  VerdictOutput,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { RESUME_DATA_BEGIN } from '../profile/extract';
import {
  assembleToneTexts,
  introducesNumber,
  renderToneData,
  rewriteTone,
} from './tone';

const REPORT: RoastReport = {
  ratings: {
    impact: 'weak',
    clarity: 'ok',
    relevance: 'strong',
    structure: 'ok',
  },
  topFindings: [],
  findings: [
    {
      check: 'text.vague',
      category: 'content',
      severity: 'major',
      quote: 'SECRET-QUOTE-LINE',
      itemRef: 'projects:1',
      neutralReason: 'This bullet names no result.',
      fixDirection: 'State what changed.',
    },
    {
      check: 'evidence.strong_repos_missing',
      category: 'evidence',
      severity: 'minor',
      quote: '',
      itemRef: null,
      neutralReason: 'The repository has 4547 stars but is not mentioned.',
      fixDirection: 'Add a project entry for it.',
    },
  ],
  stats: { droppedQuotes: 0, mergedDuplicates: 0, cappedFindings: 0 },
};
const NEUTRAL: VerdictOutput = {
  verdict: 'The resume has vague bullets.',
  strengths: ['No typos were flagged.'],
};

const GOOD: ToneRewriteOutput = {
  verdict: 'Nearly there — the bullets need results.',
  strengths: ['Great news: no typos turned up.'],
  findings: [
    {
      id: 1,
      reason: 'A repo with 4547 stars is hiding.',
      fixDirection: 'Give it a project entry.',
    },
    {
      id: 0,
      reason: 'This bullet forgot its result.',
      fixDirection: 'Say what changed.',
    },
  ],
};

function fakeLlm(out: ToneRewriteOutput) {
  const calls: LlmCallRequest<unknown>[] = [];
  const llm: LlmClient = {
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      calls.push(req as LlmCallRequest<unknown>);
      return out as unknown as T;
    },
  };
  return { llm, calls };
}

describe('introducesNumber', () => {
  it('allows kept numbers and flags new ones', () => {
    expect(introducesNumber('has 4547 stars', 'wow, 4547 stars')).toBe(false);
    expect(introducesNumber('has 4547 stars', 'about 5000 stars')).toBe(true);
    expect(introducesNumber('no numbers', 'dropped 1 thing')).toBe(true);
    expect(introducesNumber('has 12 items', 'no numbers here')).toBe(false);
  });
});

describe('renderToneData', () => {
  it('carries wording and ids only — no quotes, severity, category, check or ratings', () => {
    const data = renderToneData(REPORT, NEUTRAL);
    expect(data).toContain('id 0');
    expect(data).toContain('id 1');
    expect(data).toContain('reason: This bullet names no result.');
    expect(data).toContain('fix: State what changed.');
    for (const leak of [
      'SECRET-QUOTE-LINE',
      'major',
      'minor',
      'content',
      'text.vague',
      'projects:1',
      'impact',
      'weak',
    ]) {
      expect(data).not.toContain(leak);
    }
  });
});

describe('assembleToneTexts', () => {
  it('matches by id, not by output order, and keeps the report order', () => {
    const { texts, fallbacks } = assembleToneTexts(
      'gentle',
      REPORT,
      NEUTRAL,
      GOOD,
    );
    expect(fallbacks).toBe(0);
    expect(texts.findings).toEqual([
      {
        reason: 'This bullet forgot its result.',
        fixDirection: 'Say what changed.',
      },
      {
        reason: 'A repo with 4547 stars is hiding.',
        fixDirection: 'Give it a project entry.',
      },
    ]);
    expect(texts.verdict).toBe(GOOD.verdict);
    expect(texts.tone).toBe('gentle');
  });

  it('falls back to neutral for a missing id, unknown/duplicate ids and invented numbers', () => {
    const { texts, fallbacks } = assembleToneTexts('savage', REPORT, NEUTRAL, {
      verdict: 'Only 3 bullets are good.',
      strengths: ['a', 'b'],
      findings: [
        { id: 0, reason: 'rr', fixDirection: 'ff' },
        { id: 0, reason: 'dup', fixDirection: 'dup' },
        { id: 9, reason: 'ghost', fixDirection: 'ghost' },
      ],
    });
    expect(texts.findings).toHaveLength(2);
    expect(texts.findings[0]).toEqual({ reason: 'rr', fixDirection: 'ff' });
    expect(texts.findings[1]).toEqual({
      reason: REPORT.findings[1]?.neutralReason,
      fixDirection: REPORT.findings[1]?.fixDirection,
    });
    expect(texts.verdict).toBe(NEUTRAL.verdict); // invented "3"
    expect(texts.strengths).toEqual(NEUTRAL.strengths); // count changed
    expect(fallbacks).toBe(4);
  });
});

describe('rewriteTone', () => {
  it('makes one low-temperature call with the tone line outside the data block', async () => {
    const { llm, calls } = fakeLlm(GOOD);
    const texts = await rewriteTone({ llm }, 'savage', REPORT, NEUTRAL);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.kind).toBe('roast.tone');
    expect(calls[0]?.temperature).toBe(0.2);
    expect(calls[0]?.user.startsWith('TONE: savage\n')).toBe(true);
    expect(calls[0]?.user.indexOf('TONE: savage')).toBeLessThan(
      calls[0]?.user.indexOf(RESUME_DATA_BEGIN) ?? 0,
    );
    expect(texts.tone).toBe('savage');
  });

  it('logs counts only on fallback', async () => {
    const lines: string[] = [];
    const { llm } = fakeLlm({ ...GOOD, verdict: 'Only 9 left.' });
    await rewriteTone(
      { llm, log: (l) => lines.push(l) },
      'gentle',
      REPORT,
      NEUTRAL,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('1 wording(s)');
    expect(lines[0]).not.toContain('Only 9');
  });
});
