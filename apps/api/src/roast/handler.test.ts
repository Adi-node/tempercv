import type {
  ProfileSection,
  ResumeProfile,
  SectionAnalysisOutput,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { LlmCapacityError } from '../llm/errors';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import {
  createRoastSectionDeadHandler,
  createRoastSectionWorkHandler,
  RoastSectionJobDataSchema,
} from './handler';

/**
 * The pg-boss job boundary for section analysis, with the same fake
 * conventions as the profile handler tests: failure classification,
 * missing versions, out-of-range indexes and honest dead letters. The
 * live smoke run proves the real queue path.
 */

const SECTIONS: ProfileSection[] = [
  {
    kind: 'skills',
    title: 'SKILLS',
    items: [
      {
        id: 'skills:1',
        heading: 'Python, TypeScript and React',
        subheading: null,
        dates: null,
        bullets: [],
      },
    ],
  },
  {
    kind: 'projects',
    title: 'PROJECTS',
    items: [
      {
        id: 'projects:1',
        heading: 'Resume Roaster',
        subheading: null,
        dates: '2025',
        bullets: ['Parses resumes with position data.'],
      },
    ],
  },
];

const PROFILE: ResumeProfile = {
  sections: SECTIONS,
  contact: { name: null, email: null, phone: null, links: [] },
  warnings: [],
};

const FINDINGS: SectionAnalysisOutput = {
  findings: [
    {
      quote: 'Parses resumes with position data.',
      severity: 'minor',
      category: 'content',
      reason: 'The bullet names no outcome.',
      fixDirection: 'Say what the parser achieved.',
    },
    {
      quote: 'Resume Roaster',
      severity: 'major',
      category: 'missing_information',
      reason: 'The project has no link.',
      fixDirection: 'Add the repository link beside the project name.',
    },
  ],
};

function fakeLlm(
  output: SectionAnalysisOutput,
): LlmClient & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      calls.push(req);
      return output as unknown as T;
    },
  };
}

function makeDeps(llm: LlmClient) {
  const versions = memoryVersionsStore();
  const lines: string[] = [];
  return {
    lines,
    versions,
    async seed(): Promise<string> {
      const profile: ResumeProfile = { ...PROFILE };
      await versions.createBaseVersion(
        '00000000-0000-4000-8000-000000000001',
        profile,
        'hash',
      );
      return '00000000-0000-4000-8000-000000000001';
    },
    handler: createRoastSectionWorkHandler({
      versions,
      llm,
      log: (line: string) => lines.push(line),
    }),
  };
}

const RESUME_ID = '00000000-0000-4000-8000-000000000001';

describe('RoastSectionJobDataSchema', () => {
  it('accepts a well-formed section job and rejects the others', () => {
    expect(
      RoastSectionJobDataSchema.safeParse({
        kind: 'roast-section',
        resumeId: RESUME_ID,
        sectionIndex: 1,
      }).success,
    ).toBe(true);
    expect(
      RoastSectionJobDataSchema.safeParse({
        kind: 'roast-section',
        resumeId: RESUME_ID,
        sectionIndex: -1,
      }).success,
    ).toBe(false);
    expect(
      RoastSectionJobDataSchema.safeParse({
        kind: 'roast-section',
        resumeId: RESUME_ID,
        sectionIndex: 'one',
      }).success,
    ).toBe(false);
    expect(
      RoastSectionJobDataSchema.safeParse({
        kind: 'profile',
        resumeId: RESUME_ID,
      }).success,
    ).toBe(false);
  });
});

describe('the section-analysis work handler', () => {
  it('analyzes the stored section at the index and logs counts only', async () => {
    const llm = fakeLlm(FINDINGS);
    const { handler, lines, seed } = makeDeps(llm);
    await seed();
    const signal = new AbortController().signal;

    await handler(
      { kind: 'roast-section', resumeId: RESUME_ID, sectionIndex: 1 },
      signal,
    );

    expect(llm.calls).toHaveLength(1);
    expect(lines.some((l) => l.includes('section=projects'))).toBe(true);
    expect(lines.some((l) => /findings=2/.test(l))).toBe(true);
    // Counts only — the finding text never enters a log line.
    for (const line of lines) {
      expect(line).not.toContain('Parses resumes with position data.');
    }
  });

  it('is a quiet no-op when the resume has no base version (deleted or not extracted)', async () => {
    const llm = fakeLlm(FINDINGS);
    const { handler, lines } = makeDeps(llm);

    await handler(
      {
        kind: 'roast-section',
        resumeId: '00000000-0000-4000-8000-000000000002',
        sectionIndex: 0,
      },
      new AbortController().signal,
    );

    expect(llm.calls).toHaveLength(0);
    expect(lines.some((l) => l.includes('no base version'))).toBe(true);
  });

  it('skips an out-of-range section index honestly instead of throwing', async () => {
    const llm = fakeLlm(FINDINGS);
    const { handler, lines, seed } = makeDeps(llm);
    await seed();

    await handler(
      { kind: 'roast-section', resumeId: RESUME_ID, sectionIndex: 9 },
      new AbortController().signal,
    );

    expect(llm.calls).toHaveLength(0);
    expect(lines.some((l) => l.includes('out of range'))).toBe(true);
  });

  it('completes with an honest log on a permanent LLM failure (capacity)', async () => {
    const llm: LlmClient = {
      generate: async () => {
        throw new LlmCapacityError(501, 500);
      },
    };
    const { handler, lines, seed } = makeDeps(llm);
    await seed();

    await expect(
      handler(
        { kind: 'roast-section', resumeId: RESUME_ID, sectionIndex: 0 },
        new AbortController().signal,
      ),
    ).resolves.toBeUndefined();
    expect(lines.some((l) => l.includes('failed permanently'))).toBe(true);
  });

  it('rethrows transient errors for pg-boss to retry', async () => {
    const llm: LlmClient = {
      generate: async () => {
        throw new Error('socket hang up');
      },
    };
    const { handler, seed } = makeDeps(llm);
    await seed();

    await expect(
      handler(
        { kind: 'roast-section', resumeId: RESUME_ID, sectionIndex: 0 },
        new AbortController().signal,
      ),
    ).rejects.toThrow('socket hang up');
  });

  it('rejects malformed job data instead of running anything', async () => {
    const llm = fakeLlm(FINDINGS);
    const { handler } = makeDeps(llm);

    await expect(
      handler({ kind: 'roast-section' }, new AbortController().signal),
    ).rejects.toThrow();
    expect(llm.calls).toHaveLength(0);
  });
});

describe('the section-analysis dead-letter handler', () => {
  it('reports the retry-exhausted job honestly, without throwing', async () => {
    const lines: string[] = [];
    const handler = createRoastSectionDeadHandler({
      log: (line: string) => lines.push(line),
    });

    await handler(
      { kind: 'roast-section', resumeId: RESUME_ID, sectionIndex: 0 },
      new AbortController().signal,
    );

    expect(lines.some((l) => l.includes('failed after retries'))).toBe(true);
  });

  it('survives malformed job data — logged, never thrown', async () => {
    const lines: string[] = [];
    const handler = createRoastSectionDeadHandler({
      log: (line: string) => lines.push(line),
    });

    await expect(
      handler({ nonsense: true }, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(lines.some((l) => l.includes('unrecognizable'))).toBe(true);
  });
});
