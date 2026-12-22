import { randomUUID } from 'node:crypto';
import type { ParsedResume } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import {
  createEvidenceDeadHandler,
  createEvidenceWorkHandler,
} from './handler';
import { memoryEvidenceStore } from './memory-evidence-store';
import { EVIDENCE_RETRY_EXHAUSTED_MESSAGE } from './messages';
import type { EvidenceStore } from './store';
import type { FetchEvidence } from './types';

function parsedWithGithub(githubText: string): ParsedResume {
  return {
    pages: [{ number: 1, lines: [githubText] }],
    text: githubText,
    links: [],
    warnings: [],
  };
}

/**
 * Echo fetchers that record their calls and answer one stub row per
 * target. `h.fetch` never makes network calls (tests are offline); the
 * `fetch_error` kind is simply the cheapest schema-valid row shape.
 */
interface Harness {
  resumes: ReturnType<typeof memoryResumesStore>;
  evidence: EvidenceStore;
  calls: Array<{ source: string; targets: string[] }>;
  fetchers: {
    github: FetchEvidence;
    codeforces: FetchEvidence;
    leetcode: FetchEvidence;
  };
  fetch: typeof fetch;
}

function harness(): Harness {
  const resumes = memoryResumesStore();
  const evidence = memoryEvidenceStore();
  const calls: Array<{ source: string; targets: string[] }> = [];
  const echo =
    (source: string): FetchEvidence =>
    async (targets) => {
      calls.push({ source, targets });
      return targets.map((target) => ({
        kind: 'fetch_error',
        data: {
          source,
          target,
          message: `stub row for ${target}`,
        },
      }));
    };
  const unusedFetch: typeof fetch = (async () => {
    throw new Error('unit tests never make network calls');
  }) as typeof fetch;
  return {
    resumes,
    evidence,
    calls,
    fetchers: {
      github: echo('github'),
      codeforces: echo('codeforces'),
      leetcode: echo('leetcode'),
    },
    fetch: unusedFetch,
  };
}

describe('createEvidenceWorkHandler', () => {
  it('runs the matching fetcher and stores its tagged rows', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('github.com/sample-student'),
    );
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });

    await handler(
      { kind: 'evidence', resumeId: record.id, source: 'github' },
      new AbortController().signal,
    );

    expect(h.calls).toEqual([
      { source: 'github', targets: ['sample-student'] },
    ]);
    const stored = await h.evidence.listForResume(record.id);
    expect(stored).toHaveLength(1);
    expect(stored[0].source).toBe('github');
    expect(stored[0].kind).toBe('fetch_error');
    expect(await h.resumes.getEvidenceStatus(record.id)).toEqual({
      github: { state: 'done', message: null },
      leetcode: { state: 'pending', message: null },
      codeforces: { state: 'pending', message: null },
    });
  });

  it('goes fetching -> done and passes the abort signal through', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('github.com/sample-student'),
    );
    const seenSignals: Array<AbortSignal | undefined> = [];
    h.fetchers.github = async (targets, deps) => {
      seenSignals.push(deps.signal);
      return targets.map((target) => ({
        kind: 'fetch_error',
        data: {
          source: 'github' as const,
          target,
          message: 'x',
        },
      }));
    };
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });
    const signal = new AbortController().signal;

    await handler(
      { kind: 'evidence', resumeId: record.id, source: 'github' },
      signal,
    );

    expect(seenSignals).toEqual([signal]);
    expect(await h.resumes.getEvidenceStatus(record.id)).toMatchObject({
      github: { state: 'done' },
    });
  });

  it('marks the source skipped when detection finds no links', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('no platform links here'),
    );
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });

    await handler(
      { kind: 'evidence', resumeId: record.id, source: 'github' },
      new AbortController().signal,
    );

    expect(h.calls).toEqual([]);
    expect(await h.resumes.getEvidenceStatus(record.id)).toMatchObject({
      github: { state: 'skipped' },
    });
    expect(await h.evidence.listForResume(record.id)).toEqual([]);
  });

  it('no-ops when the resume no longer exists', async () => {
    const h = harness();
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });

    await handler(
      {
        kind: 'evidence',
        resumeId: '123e4567-e89b-12d3-a456-426614174000',
        source: 'github',
      },
      new AbortController().signal,
    );

    expect(h.calls).toEqual([]);
  });

  it('throws on a malformed job so pg-boss dead-letters it', async () => {
    const h = harness();
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });

    await expect(
      handler({ kind: 'evidence' }, new AbortController().signal),
    ).rejects.toThrow();
  });

  it('lets a fetcher throw propagate (transient: pg-boss retries)', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('github.com/sample-student'),
    );
    h.fetchers.github = async () => {
      throw new Error('simulated infrastructure failure');
    };
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });

    await expect(
      handler(
        { kind: 'evidence', resumeId: record.id, source: 'github' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('simulated infrastructure failure');
    // Nothing was stored for the source — the retry re-runs cleanly.
    expect(await h.evidence.listForResume(record.id)).toEqual([]);
  });

  it('replaces (never duplicates) a source rows across retries', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('github.com/sample-student'),
    );
    const handler = createEvidenceWorkHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      fetchers: h.fetchers,
      fetch: h.fetch,
    });

    await handler(
      { kind: 'evidence', resumeId: record.id, source: 'github' },
      new AbortController().signal,
    );
    await handler(
      { kind: 'evidence', resumeId: record.id, source: 'github' },
      new AbortController().signal,
    );

    expect(await h.evidence.listForResume(record.id)).toHaveLength(1);
  });
});

describe('createEvidenceDeadHandler', () => {
  it('marks the source failed and reports one could-not-be-checked row', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('github.com/sample-student'),
    );
    const handler = createEvidenceDeadHandler({
      resumes: h.resumes,
      evidence: h.evidence,
    });

    await handler(
      { kind: 'evidence', resumeId: record.id, source: 'github' },
      new AbortController().signal,
    );

    expect(await h.resumes.getEvidenceStatus(record.id)).toMatchObject({
      github: {
        state: 'failed',
        message: EVIDENCE_RETRY_EXHAUSTED_MESSAGE,
      },
    });
    const rows = await h.evidence.listForResume(record.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('fetch_error');
  });

  it('no-ops when the resume no longer exists', async () => {
    const h = harness();
    const handler = createEvidenceDeadHandler({
      resumes: h.resumes,
      evidence: h.evidence,
    });

    await handler(
      {
        kind: 'evidence',
        resumeId: '123e4567-e89b-12d3-a456-426614174000',
        source: 'leetcode',
      },
      new AbortController().signal,
    );
    // No row was written for a nonexistent resume.
    expect(
      await h.evidence.listForResume('123e4567-e89b-12d3-a456-426614174000'),
    ).toEqual([]);
  });

  // P1.8 review: malformed dead-letter data must not throw again inside
  // the dead queue. Recoverable resumeId + source still write the honest
  // state; anything less is logged, never thrown.
  it('survives malformed job data, marking the source failed when refs recover', async () => {
    const h = harness();
    const record = await h.resumes.createResume(
      randomUUID(),
      'Test resume',
      parsedWithGithub('github.com/sample-student'),
    );
    const lines: string[] = [];
    const handler = createEvidenceDeadHandler({
      resumes: h.resumes,
      evidence: h.evidence,
      log: (line) => lines.push(line),
    });

    // Wrong kind, valid refs — the honest state still lands.
    await handler(
      { kind: 'other', resumeId: record.id, source: 'github' },
      new AbortController().signal,
    );
    expect(await h.resumes.getEvidenceStatus(record.id)).toMatchObject({
      github: {
        state: 'failed',
        message: EVIDENCE_RETRY_EXHAUSTED_MESSAGE,
      },
    });
    const rows = await h.evidence.listForResume(record.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('fetch_error');
    // The recovery note, then the handler's usual reported tail.
    expect(lines[0]).toMatch(/invalid/);
    expect(lines[1]).toMatch(/failed after retries — reported/);

    // Unrecognizable data: logged, never thrown.
    await expect(
      handler({ junk: 1 }, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(lines[2]).toMatch(/unrecognizable/);
  });
});
