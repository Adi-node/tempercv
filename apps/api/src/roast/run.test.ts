import type { ParsedResume, ProfileSection } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { memoryEvidenceStore } from '../evidence/memory-evidence-store';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { roastAnalysisPromptVersion } from '../llm/prompts';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import { computeRoastInputHash } from './hash';
import { DAILY_ROAST_LIMIT, memoryUsageStore } from './limits';
import { memoryRoastRunsStore } from './memory-runs-store';
import { type RoastRunDeps, startRoast } from './run';

const PARSE: ParsedResume = {
  pages: [{ number: 1, lines: ['EDUCATION B.Tech', 'SKILLS Python'] }],
  text: 'EDUCATION B.Tech\nSKILLS Python',
  links: [],
  warnings: [],
};
const SECTIONS: ProfileSection[] = [
  {
    kind: 'skills',
    title: 'SKILLS',
    items: [
      {
        id: 'skills:1',
        heading: null,
        subheading: null,
        dates: null,
        bullets: ['Python'],
      },
    ],
  },
];

function fakeLlm(opts: { failVerdict?: boolean } = {}) {
  const kinds: string[] = [];
  const llm: LlmClient = {
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      kinds.push(req.kind);
      if (req.kind === 'roast.verdict') {
        if (opts.failVerdict) throw new Error('boom');
        return { verdict: 'A plain verdict.', strengths: [] } as unknown as T;
      }
      if (req.kind === 'roast.tone') {
        return {
          verdict: 'A kind verdict.',
          strengths: [],
          findings: [],
        } as unknown as T;
      }
      return { findings: [] } as unknown as T;
    },
  };
  return { llm, kinds };
}

async function setup(opts: { failVerdict?: boolean; limit?: number } = {}) {
  const resumes = memoryResumesStore();
  const versions = memoryVersionsStore();
  const { llm, kinds } = fakeLlm(opts);
  const userId = 'user-1';
  const rec = await resumes.createResume(userId, 'r', PARSE);
  await resumes.setProfileStatus(rec.id, 'ready', null);
  await versions.createBaseVersion(
    rec.id,
    {
      sections: SECTIONS,
      contact: { name: null, email: null, phone: null, links: [] } as never,
      warnings: [],
    },
    'h',
  );
  const usage = memoryUsageStore();
  const deps: RoastRunDeps = {
    llm,
    resumes,
    versions,
    evidence: memoryEvidenceStore(),
    runs: memoryRoastRunsStore(),
    usage,
    dailyLimit: opts.limit,
    now: () => new Date('2026-12-22T10:00:00Z'),
  };
  return { deps, kinds, usage, resumeId: rec.id, userId };
}

describe('computeRoastInputHash', () => {
  const base = { sections: SECTIONS, jdText: null, promptVersion: 'v' };
  it('is deterministic and sensitive to resume, JD and prompt version', () => {
    expect(computeRoastInputHash(base)).toBe(
      computeRoastInputHash({ ...base }),
    );
    expect(computeRoastInputHash({ ...base, promptVersion: 'w' })).not.toBe(
      computeRoastInputHash(base),
    );
    expect(computeRoastInputHash({ ...base, jdText: 'Backend role' })).not.toBe(
      computeRoastInputHash(base),
    );
    expect(computeRoastInputHash({ ...base, sections: [] })).not.toBe(
      computeRoastInputHash(base),
    );
  });
  it('treats JD whitespace as insignificant', () => {
    expect(computeRoastInputHash({ ...base, jdText: 'a  b\n c' })).toBe(
      computeRoastInputHash({ ...base, jdText: 'a b c' }),
    );
  });
  it('the analysis prompt version excludes the tone prompt', () => {
    expect(roastAnalysisPromptVersion()).not.toContain('tone');
    expect(roastAnalysisPromptVersion()).toContain('roast/verdict@v1');
  });
});

describe('startRoast', () => {
  it('runs once, then serves the same roast from cache for free', async () => {
    const s = await setup();
    const first = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(first.kind).toBe('started');
    if (first.kind !== 'started') return;
    await first.done;
    const llmCalls = s.kinds.length;
    expect(llmCalls).toBeGreaterThan(0);
    expect(s.usage.counts.get('user-1|2026-12-22')).toBe(1);

    const second = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(second.kind).toBe('cached');
    if (second.kind === 'cached') {
      expect(second.run.id).toBe(first.run.id);
      expect(second.run.status).toBe('complete');
      expect(second.run.verdict).toBe('A plain verdict.');
    }
    expect(s.kinds.length).toBe(llmCalls); // no LLM, no slot
    expect(s.usage.counts.get('user-1|2026-12-22')).toBe(1);
  });

  it('a tone change adds stored rewrites without re-running analysis or using a slot', async () => {
    const s = await setup();
    const first = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    if (first.kind === 'started') await first.done;
    const before = s.kinds.filter((k) => k !== 'roast.tone').length;
    const savage = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
      tone: 'savage',
    });
    expect(savage.kind).toBe('cached');
    if (savage.kind === 'cached') {
      expect(savage.run.toneTexts.savage?.verdict).toBe('A kind verdict.');
    }
    expect(s.kinds.filter((k) => k !== 'roast.tone')).toHaveLength(before);
    expect(s.kinds.filter((k) => k === 'roast.tone')).toHaveLength(1);
    // Asked again: the stored rewrite is reused.
    await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
      tone: 'savage',
    });
    expect(s.kinds.filter((k) => k === 'roast.tone')).toHaveLength(1);
    expect(s.usage.counts.get('user-1|2026-12-22')).toBe(1);
  });

  it('enforces the daily limit on NEW roasts only', async () => {
    const s = await setup({ limit: 1 });
    const first = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    if (first.kind === 'started') await first.done;
    // Cached stays free at the limit …
    expect(
      (await startRoast(s.deps, { userId: s.userId, resumeId: s.resumeId }))
        .kind,
    ).toBe('cached');
    // … but a different input (changed resume) is refused.
    s.deps.versions.getBaseVersion = async () => ({
      id: 'v2',
      name: 'x',
      sections: [{ ...SECTIONS[0], title: 'CHANGED' } as ProfileSection],
      contact: {} as never,
      updatedAt: '',
    });
    const blocked = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(blocked).toEqual({ kind: 'limit', used: 1, limit: 1 });
  });

  it('the default limit is 3 per user per day', () => {
    expect(DAILY_ROAST_LIMIT).toBe(3);
  });

  it('a failed run is marked failed and its slot is refunded', async () => {
    const s = await setup({ failVerdict: true });
    const r = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(r.kind).toBe('started');
    if (r.kind !== 'started') return;
    await r.done;
    expect((await s.deps.runs.getRun(r.run.id))?.status).toBe('failed');
    expect(s.usage.counts.get('user-1|2026-12-22')).toBe(0);
    // A failed run is not cached: retry starts a fresh one.
    const retry = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(retry.kind).toBe('started');
  });

  it('joins an identical in-flight run without paying twice', async () => {
    const s = await setup();
    const [a, b] = await Promise.all([
      startRoast(s.deps, { userId: s.userId, resumeId: s.resumeId }),
      startRoast(s.deps, { userId: s.userId, resumeId: s.resumeId }),
    ]);
    const kinds = [a.kind, b.kind].sort();
    expect(kinds[0]).toMatch(/running|cached|started/);
    expect(s.usage.counts.get('user-1|2026-12-22')).toBe(1);
    for (const r of [a, b]) if (r.kind === 'started') await r.done;
  });

  it("refuses another user's resume and an unready profile", async () => {
    const s = await setup();
    expect(
      await startRoast(s.deps, {
        userId: 'someone-else',
        resumeId: s.resumeId,
      }),
    ).toEqual({ kind: 'not_found' });
    await s.deps.resumes.setProfileStatus(s.resumeId, 'pending', null);
    expect(
      await startRoast(s.deps, { userId: s.userId, resumeId: s.resumeId }),
    ).toEqual({ kind: 'not_ready' });
  });
});
