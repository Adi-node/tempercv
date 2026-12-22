import type { RoastReport, VerdictOutput } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { loadPrompt } from '../llm/prompts';
import { RESUME_DATA_BEGIN, RESUME_DATA_END } from '../profile/extract';
import { guardStrengths, renderVerdictData, writeVerdict } from './verdict';

/**
 * The verdict stage with a fake LlmClient (the P1.5 test convention):
 * proves the rendered data message, the prompt loading and the call
 * shape. The live smoke run (a real report through real Google) is the
 * second half of the step's proof.
 */

function makeReport(overrides: Partial<RoastReport> = {}): RoastReport {
  return {
    ratings: {
      impact: 'weak',
      clarity: 'strong',
      relevance: 'strong',
      structure: 'weak',
    },
    topFindings: [
      {
        check: 'evidence.strong_repos_missing',
        category: 'evidence',
        severity: 'major',
        quote: '',
        itemRef: null,
        neutralReason:
          'The GitHub repository sample/audio-noise has 4547 stars but no resume item or link mentions it.',
        fixDirection:
          'Add a project entry for it with what you built and a link to the repository.',
      },
    ],
    findings: [
      {
        check: 'text.missing_dates',
        category: 'missing_information',
        severity: 'major',
        quote: 'Intern at Sample Corp',
        itemRef: 'experience:1',
        neutralReason: 'This experience entry has no dates.',
        fixDirection: 'Add the month and year range to the entry.',
      },
      {
        check: 'evidence.strong_repos_missing',
        category: 'evidence',
        severity: 'major',
        quote: '',
        itemRef: null,
        neutralReason:
          'The GitHub repository sample/audio-noise has 4547 stars but no resume item or link mentions it.',
        fixDirection:
          'Add a project entry for it with what you built and a link to the repository.',
      },
    ],
    stats: { droppedQuotes: 0, mergedDuplicates: 0, cappedFindings: 0 },
    ...overrides,
  };
}

interface CapturedCall {
  kind: string;
  system: string;
  user: string;
  temperature?: number;
}

function fakeLlm(output: VerdictOutput): LlmClient & { calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  return {
    calls,
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      calls.push({
        kind: req.kind,
        system: req.system,
        user: req.user,
        temperature: req.temperature,
      });
      return output as unknown as T;
    },
  };
}

const ONE_STRENGTH: VerdictOutput = {
  verdict: 'The resume reads cleanly but key entries lack dates.',
  strengths: ['No typos or inconsistent dates were flagged.'],
};

describe('renderVerdictData', () => {
  it('renders the four code-computed ratings in display order', () => {
    const data = renderVerdictData(makeReport());
    expect(data).toContain('RATINGS (computed by code');
    expect(data.indexOf('impact: weak')).toBeGreaterThan(-1);
    expect(data.indexOf('clarity: strong')).toBeGreaterThan(
      data.indexOf('impact: weak'),
    );
    expect(data.indexOf('relevance: strong')).toBeGreaterThan(
      data.indexOf('clarity: strong'),
    );
    expect(data.indexOf('structure: weak')).toBeGreaterThan(
      data.indexOf('relevance: strong'),
    );
  });

  it('renders each finding as severity, category and reason in display order', () => {
    const data = renderVerdictData(makeReport());
    const first = data.indexOf(
      '[major] [missing_information] This experience entry has no dates.',
    );
    const second = data.indexOf('[major] [evidence]');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
  });

  it('carries no quotes, fix directions or check ids — nothing the verdict cannot use', () => {
    const data = renderVerdictData(makeReport());
    // The fixture's quote and fix directions are distinctive strings;
    // none of them may leak into the data block.
    expect(data).not.toContain('Intern at Sample Corp');
    expect(data).not.toContain('Add the month and year range');
    expect(data).not.toContain('Add a project entry for it');
    expect(data).not.toContain('text.missing_dates');
    expect(data).not.toContain('evidence.strong_repos_missing');
  });

  it('never carries contact — the report shape has none to leak', () => {
    // RoastReport has no contact field at all; this pins the shape the
    // privacy rule depends on (the module could not leak what it never
    // receives).
    expect(Object.keys(makeReport()).sort()).toEqual([
      'findings',
      'ratings',
      'stats',
      'topFindings',
    ]);
  });

  it('states the clean case honestly when no findings survived', () => {
    const data = renderVerdictData(
      makeReport({ findings: [], topFindings: [] }),
    );
    expect(data).toContain('(none — the report found no problems)');
    // And no stale finding lines.
    expect(data).not.toContain('missing_information');
  });

  it('is deterministic — the same report renders the same data', () => {
    const report = makeReport();
    expect(renderVerdictData(report)).toBe(renderVerdictData(report));
  });
});

describe('guardStrengths (the code guard on rating restatements)', () => {
  it('drops a strength that names any rating dimension, case-insensitively', () => {
    const out = guardStrengths([
      'The document maintains strong clarity throughout the text.',
      'Impact comes through in the projects section.',
      'Relevance is strong.',
      'Good use of STRUCTURE.',
      'No typos or inconsistent dates were flagged.',
    ]);
    expect(out.dropped).toBe(4);
    expect(out.strengths).toEqual([
      'No typos or inconsistent dates were flagged.',
    ]);
  });

  it('keeps honest sentences the dimension words merely appear inside', () => {
    const out = guardStrengths([
      'Structures the projects section clearly, per the findings.',
      'The report shows impactful, verifiable work.',
    ]);
    expect(out.dropped).toBe(0);
    expect(out.strengths).toHaveLength(2);
  });

  it('drops every strength when the model only restated ratings', () => {
    const out = guardStrengths(['Clarity is strong.']);
    expect(out.dropped).toBe(1);
    expect(out.strengths).toEqual([]);
  });
});

describe('writeVerdict', () => {
  it('loads the verdict prompt, wraps the report data, returns the output', async () => {
    const llm = fakeLlm(ONE_STRENGTH);
    const report = makeReport();

    const out = await writeVerdict({ llm, log: () => {} }, report);

    expect(out).toEqual(ONE_STRENGTH);
    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0];
    expect(call.kind).toBe('roast.verdict');
    expect(call.system).toBe(loadPrompt('roast/verdict'));
    expect(call.temperature).toBe(0);
    // The data message: the report's own content, inside the markers.
    expect(call.user.startsWith(`${RESUME_DATA_BEGIN}\n`)).toBe(true);
    expect(call.user.endsWith(`\n${RESUME_DATA_END}`)).toBe(true);
    expect(call.user).toContain('impact: weak');
    expect(call.user).toContain('[major] [evidence]');
  });

  it('sends the model no resume line — only the report data', async () => {
    const llm = fakeLlm(ONE_STRENGTH);
    await writeVerdict({ llm, log: () => {} }, makeReport());
    expect(llm.calls[0].user).not.toContain('Intern at Sample Corp');
  });

  it('passes the honest empty strengths answer through untouched', async () => {
    const empty: VerdictOutput = {
      verdict: 'Every problem type the report checks was flagged.',
      strengths: [],
    };
    const llm = fakeLlm(empty);
    const out = await writeVerdict({ llm, log: () => {} }, makeReport());
    expect(out).toEqual(empty);
  });

  it('drops a rating-restating strength before it can be stored, and counts it', async () => {
    const lines: string[] = [];
    const llm = fakeLlm({
      verdict: 'Solid base, held back by missing dates.',
      strengths: [
        'No typos or inconsistent dates were flagged.',
        'The document maintains strong clarity throughout the text.',
      ],
    });

    const out = await writeVerdict(
      { llm, log: (l) => lines.push(l) },
      makeReport(),
    );

    expect(out.strengths).toEqual([
      'No typos or inconsistent dates were flagged.',
    ]);
    expect(lines).toEqual([
      'verdict: dropped 1 rating-restating strength(s) — code guard, counts only',
    ]);
  });
});
