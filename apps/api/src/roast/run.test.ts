import { readFileSync } from 'node:fs';
import type { ParsedResume, ProfileSection } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { memoryEvidenceStore } from '../evidence/memory-evidence-store';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { roastAnalysisPromptVersion } from '../llm/prompts';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import { computeRoastInputHash } from './hash';
import { memoryJdStore } from './jd/memory-store';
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
    jds: memoryJdStore(),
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
      contentHash: 'h2',
      jdId: null,
      isBase: true,
      edited: false,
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

describe('startRoast progress emission (P2.8)', () => {
  it('streams the blueprint stages in order and settles last', async () => {
    const s = await setup();
    const stages: Array<
      [runId: string, state: { stage: string; sectionsDone?: number[] }]
    > = [];
    const settled: string[] = [];
    s.deps.onProgress = (runId, state) => {
      stages.push([
        runId,
        { stage: state.stage, sectionsDone: state.sectionsDone },
      ]);
    };
    s.deps.onSettled = (runId) => {
      settled.push(runId);
    };
    const result = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(result.kind).toBe('started');
    if (result.kind !== 'started') return;
    await result.done;

    const seq = stages.map(([, state]) => state.stage);
    // The blueprint's streaming order, verbatim: formatting → GitHub
    // → each section → verdict → (no tone asked) → done.
    expect(seq).toEqual([
      'formatting',
      'evidence',
      'sections',
      'sections',
      'verdict',
      'done',
    ]);
    // The sections stage knows its total and its completion index.
    const sectionsEvents = stages.filter(([, st]) => st.stage === 'sections');
    expect(sectionsEvents[0][1].sectionsDone).toEqual([]);
    expect(sectionsEvents[1][1].sectionsDone).toEqual([0]);
    // Every emission carried the same runId, and settle came after all.
    expect(new Set(stages.map(([runId]) => runId)).size).toBe(1);
    expect(settled).toEqual([result.run.id]);
  });

  it('emits the tone stage only when a rewrite tone was asked for', async () => {
    const s = await setup();
    const seq: string[] = [];
    s.deps.onProgress = (_runId, state) => {
      seq.push(state.stage);
    };
    const result = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
      tone: 'savage',
    });
    if (result.kind !== 'started') throw new Error('expected started');
    await result.done;
    expect(seq).toContain('tone');
    expect(seq[seq.length - 1]).toBe('done');
  });

  it('settles even when the run fails — no progress beyond the failure', async () => {
    const s = await setup({ failVerdict: true });
    const seq: string[] = [];
    const settled: string[] = [];
    s.deps.onProgress = (_runId, state) => {
      seq.push(state.stage);
    };
    s.deps.onSettled = (runId) => {
      settled.push(runId);
    };
    const result = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    if (result.kind !== 'started') throw new Error('expected started');
    await result.done;
    // The failure happened at the verdict stage: formatting, evidence,
    // sections ran; 'done' never arrives; the registry entry still goes.
    expect(seq).toContain('verdict');
    expect(seq).not.toContain('done');
    expect(settled).toHaveLength(1);
  });
});

describe('startRoast with a job description (P2.8b)', () => {
  const jdText = 'Required: Python and Kubernetes.';
  const run = async (s: Awaited<ReturnType<typeof setup>>, jd?: string) => {
    const started = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
      ...(jd === undefined ? {} : { jdText: jd }),
    });
    if (started.kind === 'started') await started.done;
    if (!('run' in started)) throw new Error(started.kind);
    const stored = await s.deps.runs.getRun(started.run.id);
    if (!stored) throw new Error('run is gone');
    return { kind: started.kind, run: stored };
  };

  it('adds the keyword gap and one relevance call, scoring Relevance', async () => {
    const s = await setup();
    const { run: stored } = await run(s, jdText);
    expect(s.kinds.filter((k) => k === 'roast.relevance')).toHaveLength(1);
    const gaps = stored.findings.filter(
      (f) => f.category === 'missing_information',
    );
    expect(
      gaps.some((f) => f.neutralReason.includes('Kubernetes')),
    ).toBeTruthy();
    expect(gaps.some((f) => f.neutralReason.includes('Python'))).toBe(false);
    expect(stored.ratings?.relevance).toBe('weak');
  });

  it('a roast without a JD makes no JD call, finding or key change', async () => {
    const s = await setup();
    const { run: stored } = await run(s);
    expect(s.kinds).not.toContain('roast.relevance');
    expect(stored.promptVersion).toBe(roastAnalysisPromptVersion());
    expect(stored.promptVersion).not.toContain('relevance');
    expect(stored.ratings?.relevance).toBe('strong');
    // Blank text is no JD: the same cached run.
    expect((await run(s, '   ')).kind).toBe('cached');
  });

  it('extracts the keywords once per JD and records the row on the run', async () => {
    const s = await setup();
    const jds = s.deps.jds as ReturnType<typeof memoryJdStore>;
    let saves = 0;
    const save = jds.save.bind(jds);
    jds.save = (userId, jd) => {
      saves += 1;
      return save(userId, jd);
    };
    const first = await run(s, `${jdText} Mail hr@corp.com`);
    await run(s, `${jdText}   Mail hr@corp.com`);
    expect(saves).toBe(1);
    const row = [...jds.rows.values()][0];
    expect(row.text).not.toContain('hr@corp.com');
    const runs = s.deps.runs as ReturnType<typeof memoryRoastRunsStore>;
    expect(runs.jdIds.get(first.run.id)).toBe(row.id);
  });
});

describe('startRoast after editing (P3.1)', () => {
  const edit = async (
    s: Awaited<ReturnType<typeof setup>>,
    sections: ProfileSection[],
  ) => {
    const base = await s.deps.versions.getBaseVersion(s.resumeId);
    await s.deps.versions.saveSections(s.resumeId, base?.id ?? '', {
      sections,
      baseHash: base?.contentHash ?? '',
      newHash: 'h2',
    });
  };

  it('never sends typed-in contact details or hidden sections', async () => {
    const s = await setup();
    const sent: string[] = [];
    const inner = s.deps.llm;
    s.deps.llm = {
      generate: (req) => {
        sent.push(req.user);
        return inner.generate(req);
      },
    };
    await edit(s, [
      {
        ...SECTIONS[0],
        items: [{ ...SECTIONS[0].items[0], bullets: ['mail me@example.com'] }],
      },
      { ...SECTIONS[0], title: 'SECRETSECTION', hidden: true },
    ]);
    const result = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    if (result.kind === 'started') await result.done;
    const prompts = sent.join('\n');
    expect(prompts).toContain('[EMAIL]');
    expect(prompts).not.toContain('me@example.com');
    expect(prompts).not.toContain('SECRETSECTION');
  });

  it('refuses a resume with nothing visible, without taking a slot', async () => {
    const s = await setup();
    await edit(s, [{ ...SECTIONS[0], hidden: true }]);
    const result = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
    });
    expect(result.kind).toBe('empty');
    expect(s.kinds).toEqual([]);
    expect(s.usage.counts.size).toBe(0);
  });
});

describe('startRoast on an edited version (P3.9)', () => {
  // Stands in for our export: its stream order earns a parse warning that the
  // upload (PARSE) does not have, so the findings show which one was read.
  const EXPORT = readFileSync(
    new URL('../../fixtures/sample-resume.pdf', import.meta.url),
  );
  const URL_A = 'https://github.com/test-person/secret-repo';
  const URL_B = 'https://secret.example.com/';

  const printed = (s: Awaited<ReturnType<typeof setup>>) => {
    const html: string[] = [];
    s.deps.renderPdf = async (page) => {
      html.push(page);
      // A copy: the parser consumes its input.
      return new Uint8Array(EXPORT);
    };
    return html;
  };
  const save = async (
    s: Awaited<ReturnType<typeof setup>>,
    links: string[] | undefined,
    newHash: string,
  ) => {
    const base = await s.deps.versions.getBaseVersion(s.resumeId);
    const sections = SECTIONS.map((section) => ({
      ...section,
      items: section.items.map((i) => ({ ...i, ...(links && { links }) })),
    }));
    await s.deps.versions.saveSections(s.resumeId, base?.id ?? '', {
      sections,
      baseHash: base?.contentHash ?? '',
      newHash,
    });
  };
  const roast = async (
    s: Awaited<ReturnType<typeof setup>>,
    jdText?: string,
  ) => {
    const result = await startRoast(s.deps, {
      userId: s.userId,
      resumeId: s.resumeId,
      tone: 'savage',
      jdText,
    });
    if (result.kind === 'started') await result.done;
    if (!('run' in result)) throw new Error(result.kind);
    const run = await s.deps.runs.getRun(result.run.id);
    expect(run?.status).toBe('complete');
    return { kind: result.kind, findings: JSON.stringify(run?.findings) };
  };

  it('never renders an unedited version', async () => {
    const s = await setup();
    const html = printed(s);
    const { findings } = await roast(s);
    expect(html).toEqual([]);
    expect(findings).not.toContain('order');
  });

  it('reads our own export once edited', async () => {
    const s = await setup();
    const html = printed(s);
    await save(s, [URL_A], 'h2');
    const { findings } = await roast(s);
    expect(html).toHaveLength(1);
    expect(html[0]).toContain('Python');
    expect(findings).toContain('order');
  });

  it.each<[string, () => Promise<Uint8Array>]>([
    [
      'print',
      async () => {
        throw new Error('chromium died');
      },
    ],
    ['parse', async () => new TextEncoder().encode('no pdf')],
  ])('falls back to the upload when the %s fails', async (_, renderPdf) => {
    const s = await setup();
    const lines: string[] = [];
    s.deps.log = (line) => lines.push(line);
    s.deps.renderPdf = renderPdf;
    await save(s, undefined, 'h2');
    const { findings } = await roast(s);
    expect(findings).not.toContain('order');
    expect(lines.join('\n')).toContain('export could not be read');
  });

  it('re-roasts on a link change of an edited version only', async () => {
    const s = await setup();
    await save(s, [URL_A], 'h2');
    expect((await roast(s)).kind).toBe('started');
    expect((await roast(s)).kind).toBe('cached');
    await save(s, [URL_B], 'h3');
    expect((await roast(s)).kind).toBe('started');

    // Unedited: stored links do not enter the hash.
    const plain = await setup();
    const base = await plain.deps.versions.getBaseVersion(plain.resumeId);
    if (!base) throw new Error('no base');
    base.sections = [
      {
        ...base.sections[0],
        items: [{ ...SECTIONS[0].items[0], links: [URL_A] }],
      } as ProfileSection,
    ];
    plain.deps.versions.getBaseVersion = async () => base;
    await roast(plain);
    const hash = computeRoastInputHash({
      sections: SECTIONS,
      jdText: null,
      promptVersion: roastAnalysisPromptVersion(),
    });
    expect(await plain.deps.runs.findByHash(base.id, hash)).not.toBeNull();
  });

  it('puts no link URL in any LLM request', async () => {
    const s = await setup();
    printed(s);
    const sent: string[] = [];
    const inner = s.deps.llm;
    s.deps.llm = {
      generate: (req) => {
        sent.push(req.system, req.user);
        return inner.generate(req);
      },
    };
    await save(s, [URL_A, URL_B], 'h2');
    await roast(s, 'Required: Python and Kubernetes.');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join('\n')).not.toMatch(/secret-repo|secret\.example/);
  });
});
