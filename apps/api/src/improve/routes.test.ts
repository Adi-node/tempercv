import {
  type ResumeProfile,
  SectionRunEventSchema,
  SuggestionStateResponseSchema,
} from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { memoryAuthStore } from '../auth/memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE } from '../auth/session';
import { memoryEvidenceStore } from '../evidence/memory-evidence-store';
import type { LlmCallRequest, LlmClient } from '../llm/client';
import { profileContentHash } from '../profile/build';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import { memoryJdStore } from '../roast/jd/memory-store';
import { memoryUsageStore } from '../roast/limits';
import { memoryRoastRunsStore } from '../roast/memory-runs-store';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import { IMPROVE_MESSAGES } from './routes';
import { memorySuggestionsStore } from './store';

const BULLET = 'Worked on a REST API in Node.js';
const OTHER = 'Wrote unit tests';
const GOOD = {
  suggestedText: 'Built a REST API in Node.js serving [X users]',
  reason: 'Plain verb and a number to fill in.',
  factsUsed: ['Worked on a REST API in Node.js', 'Led a team of five'],
  questions: [{ placeholder: '[X users]', question: 'How many users?' }],
};
const INVENTED = {
  ...GOOD,
  suggestedText: 'Built a Kubernetes platform serving 5,000 users',
  questions: [],
};

const PROFILE: ResumeProfile = {
  sections: [
    {
      kind: 'projects',
      title: 'Projects',
      items: [
        {
          id: 'projects:1',
          heading: 'Inventory app',
          subheading: null,
          dates: null,
          bullets: [BULLET, OTHER],
        },
      ],
    },
  ],
  contact: { name: null, email: null, phone: null, links: [] },
  warnings: [],
};

async function setup(replies: unknown[] = [GOOD]) {
  const authStore = memoryAuthStore();
  const resumes = memoryResumesStore();
  const versions = memoryVersionsStore();
  const suggestions = memorySuggestionsStore();
  const usage = memoryUsageStore();
  const runs = memoryRoastRunsStore();
  const calls: LlmCallRequest<unknown>[] = [];
  const llm: LlmClient = {
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      calls.push(req as LlmCallRequest<unknown>);
      const reply = replies[Math.min(calls.length, replies.length) - 1];
      if (reply instanceof Error) throw reply;
      return req.schema.parse(reply);
    },
  };
  const user = await authStore.upsertUserByGoogleId('g', 'o@test.invalid');
  const token = newToken();
  await authStore.createSession(
    user.id,
    hashToken(token),
    new Date(Date.now() + 60_000),
  );
  const cookie = `${SESSION_COOKIE}=${token}`;
  const resume = await resumes.createResume(user.id, 'cv', {
    pages: [{ number: 1, lines: [] }],
    text: '',
    links: [],
    warnings: [],
  });
  const base = await versions.createBaseVersion(
    resume.id,
    PROFILE,
    profileContentHash(PROFILE),
  );
  const app = createApp(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      authStore,
      resumes,
      versions,
      runs,
      suggestions,
      renderPdf: async () => new Uint8Array(),
    },
    {
      authStore,
      resumes,
      versions,
      evidence: memoryEvidenceStore(),
      suggestions,
      usage,
      llm,
      jds: memoryJdStore(),
      runs,
    },
  );
  const root = `/api/resumes/${resume.id}/versions`;
  const at = (id: string) => `${root}/${id}`;
  const post = (path: string, body: object = {}) =>
    request(app).post(path).set('Cookie', cookie).send(body);
  const improve = (bullet = BULLET, id = base.id) =>
    post(`${at(id)}/suggestions`, { itemId: 'projects:1', bullet });
  const state = async (id = base.id) =>
    SuggestionStateResponseSchema.parse(
      (
        await request(app)
          .get(`${at(id)}/suggestion`)
          .set('Cookie', cookie)
      ).body,
    );
  const bullets = async (id: string) =>
    (await versions.getVersion(resume.id, id))?.sections[0].items[0].bullets;
  return {
    app,
    cookie,
    root,
    at,
    post,
    improve,
    state,
    bullets,
    calls,
    suggestions,
    usage,
    userId: user.id,
    resumeId: resume.id,
    versions,
    runs,
    baseId: base.id,
  };
}

const PLAIN = {
  suggestedText: 'Built unit tests',
  reason: 'Plain verb.',
  factsUsed: [],
  questions: [],
};
const NO_CHANGES = { changes: [] };

describe('improve a section (P3.4)', () => {
  const run = async (t: Awaited<ReturnType<typeof setup>>, body = {}) => {
    const res = await t.post(`${t.at(t.baseId)}/section-suggestions`, {
      section: 0,
      title: 'Projects',
      ...body,
    });
    const events = res.text.startsWith('data: ')
      ? res.text
          .trim()
          .split('\n\n')
          .map((frame) =>
            SectionRunEventSchema.parse(JSON.parse(frame.slice(6))),
          )
      : [];
    const last = events.at(-1);
    return {
      res,
      events,
      done: last?.type === 'done' ? last : null,
      texts:
        last?.type === 'done'
          ? last.state.suggestions.map((x) => x.suggestedText)
          : [],
    };
  };

  it('lists a change per bullet, evens them out, counts each', async () => {
    const t = await setup([
      GOOD,
      PLAIN,
      { changes: [{ id: 'b2', text: 'Wrote unit tests' }] },
    ]);
    const out = await run(t);
    expect(out.texts).toEqual([GOOD.suggestedText, 'Wrote unit tests']);
    expect(out.done?.state.used).toBe(2);
    expect(out.done?.note).toBeNull();
    expect(out.events.filter((e) => e.type === 'progress')).toHaveLength(3);
    expect(t.calls.map((c) => c.kind)).toEqual([
      'improve.bullet',
      'improve.bullet',
      'improve.section',
    ]);
    // Each one is then reviewed on its own.
    for (const { id } of out.done?.state.suggestions ?? []) {
      const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/reject`);
      expect(res.status).toBe(200);
    }
    expect((await t.state()).suggestions).toEqual([]);
  });

  it('drops a consistency change that adds or loses a fact', async () => {
    const t = await setup([
      GOOD,
      PLAIN,
      {
        changes: [
          { id: 'b1', text: 'Wrote a REST API serving [X users]' },
          { id: 'b2', text: 'Wrote unit tests in Kubernetes' },
        ],
      },
    ]);
    expect((await run(t)).texts).toEqual([
      GOOD.suggestedText,
      PLAIN.suggestedText,
    ]);
  });

  it('keeps the rewrites when the consistency pass fails', async () => {
    const t = await setup([GOOD, PLAIN, new Error('boom')]);
    expect((await run(t)).texts).toHaveLength(2);
  });

  it('refunds a bullet that got nothing and says so', async () => {
    const t = await setup([GOOD, new Error('boom'), NO_CHANGES]);
    const out = await run(t);
    expect(out.texts).toEqual([GOOD.suggestedText]);
    expect(out.done?.state.used).toBe(1);
    expect(out.done?.note).toContain('1 of 2 bullets');
  });

  it('refunds everything when nothing could be written', async () => {
    const t = await setup([new Error('boom')]);
    const out = await run(t);
    expect(out.events.at(-1)).toEqual({
      type: 'error',
      message: IMPROVE_MESSAGES.failed,
    });
    expect((await t.state()).used).toBe(0);
  });

  it('improves only as many bullets as today allows', async () => {
    const t = await setup([GOOD, NO_CHANGES]);
    const day = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < 19; i++) {
      await t.usage.consumeSuggestion(t.userId, day, 20);
    }
    const out = await run(t);
    expect(out.texts).toHaveLength(1);
    expect(out.done?.state.used).toBe(20);
    expect(out.done?.note).toContain('1 more bullets');
    for (const { id } of out.done?.state.suggestions ?? []) {
      await t.post(`${t.at(t.baseId)}/suggestions/${id}/reject`);
    }
    expect((await run(t)).res.status).toBe(429);
  });

  it('refuses a moved section and an unreviewed list', async () => {
    const t = await setup();
    expect((await run(t, { title: 'Skills' })).res.status).toBe(409);
    await t.improve();
    const res = (await run(t)).res;
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(IMPROVE_MESSAGES.oneAtATime);
  });
});

describe('improve one bullet (P3.3)', () => {
  it('suggests, keeps only real facts, and costs one slot once', async () => {
    const t = await setup();
    const first = await t.improve();
    expect(first.status).toBe(200);
    expect(first.body.used).toBe(1);
    expect(first.body.suggestions[0].suggestedText).toBe(GOOD.suggestedText);
    expect(first.body.suggestions[0].factsUsed).toEqual([BULLET]);

    const again = await t.improve();
    expect(again.body.suggestions[0].id).toBe(first.body.suggestions[0].id);
    expect(again.body.used).toBe(1);
    expect(t.calls).toHaveLength(1);
  });

  it('allows one open suggestion at a time', async () => {
    const t = await setup();
    await t.improve();
    const res = await t.improve(OTHER);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(IMPROVE_MESSAGES.oneAtATime);
  });

  it('regenerates an invented answer and names what was refused', async () => {
    const t = await setup([INVENTED, GOOD]);
    const res = await t.improve();
    expect(res.status).toBe(200);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1].user).toContain('NOT ALLOWED:');
  });

  it('gives up after three inventions and refunds the slot', async () => {
    const t = await setup([INVENTED]);
    const res = await t.improve();
    expect(res.status).toBe(422);
    expect(t.calls).toHaveLength(3);
    expect(await t.state()).toMatchObject({ suggestions: [], used: 0 });
  });

  it('refunds the slot when the provider fails', async () => {
    const t = await setup([new Error('boom')]);
    expect((await t.improve()).status).toBe(502);
    expect((await t.state()).used).toBe(0);
  });

  it('never sends a bullet holding contact details', async () => {
    const t = await setup();
    const bullet = 'Mail me at someone@example.com';
    const base = await t.versions.getVersion(t.resumeId, t.baseId);
    const sections = structuredClone(base?.sections ?? []);
    sections[0].items[0].bullets[0] = bullet;
    await t.versions.saveSections(t.resumeId, t.baseId, {
      sections,
      baseHash: base?.contentHash ?? '',
      newHash: 'h2',
    });
    const res = await t.improve(bullet);
    expect(res.status).toBe(422);
    expect(res.body.message).toBe(IMPROVE_MESSAGES.contact);
    expect(t.calls).toHaveLength(0);
  });

  it('stops at twenty a day', async () => {
    const t = await setup();
    let id = (await t.improve()).body.suggestions[0].id;
    for (let i = 1; i < 20; i++) {
      const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/another`);
      expect(res.status).toBe(200);
      id = res.body.suggestions[0].id;
    }
    const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/another`);
    expect(res.status).toBe(429);
    // The open one survives a refused "Try another".
    expect((await t.state()).suggestions[0]?.id).toBe(id);
    expect(t.calls[1].user).toContain('AVOID REPEATING:');
  });

  it('fills answers on accept and, on a copy, writes the profile', async () => {
    const t = await setup();
    const copy = (await t.post(t.root)).body.id as string;
    const id = (await t.improve(BULLET, copy)).body.suggestions[0].id;
    const res = await t.post(`${t.at(copy)}/suggestions/${id}/accept`, {
      answers: { '[X users]': '200', '[X ms]': '9' },
    });
    expect(res.body.text).toBe('Built a REST API in Node.js serving 200 users');
    expect(await t.bullets(t.baseId)).toEqual([res.body.text, OTHER]);
    // The editor applies the copy's own text.
    expect(await t.bullets(copy)).toEqual([BULLET, OTHER]);
    expect((await t.state(copy)).suggestions).toEqual([]);
  });

  it('keeps an unanswered placeholder and rejects on request', async () => {
    const t = await setup();
    const id = (await t.improve()).body.suggestions[0].id;
    const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/accept`, {
      answers: {},
    });
    expect(res.body.text).toBe(GOOD.suggestedText);
    const next = (await t.improve(OTHER)).body.suggestions[0].id;
    await t.post(`${t.at(t.baseId)}/suggestions/${next}/reject`);
    expect(t.suggestions.rows.at(-1)?.status).toBe('rejected');
  });

  it('marks the suggestion stale when its bullet is edited', async () => {
    const t = await setup();
    const id = (await t.improve()).body.suggestions[0].id;
    const base = await t.versions.getVersion(t.resumeId, t.baseId);
    const sections = structuredClone(base?.sections ?? []);
    sections[0].items[0].bullets[0] = 'Edited by hand';
    await request(t.app)
      .put(t.at(t.baseId))
      .set('Cookie', t.cookie)
      .send({ sections, baseHash: base?.contentHash });
    expect(t.suggestions.rows[0].status).toBe('stale');
    const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/accept`, {
      answers: {},
    });
    expect(res.status).toBe(409);
  });

  it('is closed to everyone but the owner', async () => {
    const t = await setup();
    const res = await request(t.app).get(`${t.at(t.baseId)}/suggestion`);
    expect(res.status).toBe(401);
  });
});

describe('fix a finding (P3.5)', () => {
  const finding = (quote: string) => ({
    check: 'section.content',
    category: 'content' as const,
    severity: 'major' as const,
    quote,
    itemRef: 'projects:1',
    neutralReason: 'Vague.',
    fixDirection: 'Say what the API did.',
  });
  const roasted = async (quote: string, replies?: unknown[]) => {
    const t = await setup(replies);
    const { run } = await t.runs.createRun(t.baseId, 'h', 'p');
    await t.runs.completeRun(run.id, {
      ratings: {
        impact: 'weak',
        clarity: 'strong',
        relevance: 'strong',
        structure: 'strong',
      },
      verdict: 'Vague.',
      strengths: [],
      findings: [finding(quote)],
    });
    const stored = await t.runs.getRun(run.id);
    const findingId = stored?.findings[0].id;
    const fix = (bullet = BULLET) =>
      t.post(`${t.at(t.baseId)}/suggestions`, {
        itemId: 'projects:1',
        bullet,
        findingId,
      });
    return { ...t, fix };
  };

  it('sends the fix direction, again on Try another, never as a fact', async () => {
    const t = await roasted('REST API', [GOOD]);
    const res = await t.fix();
    expect(res.status).toBe(200);
    expect(t.calls[0].user).toContain('FIX REQUESTED:');
    expect(t.calls[0].user).toContain('Say what the API did.');
    const [open] = SuggestionStateResponseSchema.parse(res.body).suggestions;
    await t.post(`${t.at(t.baseId)}/suggestions/${open.id}/another`);
    expect(t.calls[1].user).toContain('Say what the API did.');
  });

  it('refuses a finding that points elsewhere, at no cost', async () => {
    const t = await roasted('REST API');
    const res = await t.fix(OTHER);
    expect(res.status).toBe(409);
    expect(t.calls).toHaveLength(0);
    expect((await t.state()).used).toBe(0);
  });
});

describe('headline or summary (P3.5)', () => {
  const write = (t: Awaited<ReturnType<typeof setup>>) =>
    t.post(`${t.at(t.baseId)}/headline`, { kind: 'summary', previous: [] });

  it('writes from the resume lines and counts one suggestion', async () => {
    const t = await setup([
      { text: 'Built a REST API in Node.js.', factsUsed: ['made up'] },
    ]);
    const res = await write(t);
    expect(res.body).toMatchObject({
      text: 'Built a REST API in Node.js.',
      factsUsed: [],
      used: 1,
    });
    expect(t.calls[0].user).toContain('WRITE: SUMMARY');
  });

  it('refunds when every try adds a technology', async () => {
    const t = await setup([{ text: 'Kubernetes expert.', factsUsed: [] }]);
    const res = await write(t);
    expect(res.status).toBe(422);
    expect(t.calls).toHaveLength(3);
    expect((await t.state()).used).toBe(0);
  });
});

describe('tailor for a job (P3.5)', () => {
  const tailor = (
    t: Awaited<ReturnType<typeof setup>>,
    jdText = 'Required: Node.js, Docker',
  ) => t.post(`${t.at(t.baseId)}/tailor`, { jdText });

  it('makes a reordered copy, explains it, and reuses it for free', async () => {
    const t = await setup([{ explanation: 'Your Node.js work moved up.' }]);
    const version = await t.versions.getVersion(t.resumeId, t.baseId);
    const sections = structuredClone(version?.sections ?? []);
    sections[0].items[0].bullets = [OTHER, BULLET];
    await t.versions.saveSections(t.resumeId, t.baseId, {
      sections,
      baseHash: version?.contentHash ?? '',
      newHash: 'x',
    });

    const res = await tailor(t);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      version: { name: 'Tailored 1', isBase: false },
      explanation: 'Your Node.js work moved up.',
      matched: ['NodeJS'],
      missing: ['Docker'],
    });
    expect(await t.bullets(res.body.version.id)).toEqual([BULLET, OTHER]);
    expect(await t.bullets(t.baseId)).toEqual([OTHER, BULLET]);
    expect(t.calls[0].user).not.toContain('Docker');
    expect((await t.state()).used).toBe(1);

    const again = await tailor(t);
    expect(again.body.version.id).toBe(res.body.version.id);
    expect(t.calls).toHaveLength(1);
    expect((await t.state()).used).toBe(1);
  });

  it('keeps the code sentence when the explanation adds a technology', async () => {
    const t = await setup([{ explanation: 'Your Docker work moved up.' }]);
    const version = await t.versions.getVersion(t.resumeId, t.baseId);
    const sections = structuredClone(version?.sections ?? []);
    sections[0].items[0].bullets = [OTHER, BULLET];
    await t.versions.saveSections(t.resumeId, t.baseId, {
      sections,
      baseHash: version?.contentHash ?? '',
      newHash: 'x',
    });
    const res = await tailor(t);
    expect(res.body.explanation).toContain('were moved up');
    expect((await t.state()).used).toBe(0);
  });

  it('refuses a job description with no technology it knows', async () => {
    const t = await setup();
    const res = await tailor(t, 'We want a friendly person.');
    expect(res.status).toBe(422);
    expect(await t.versions.listVersions(t.resumeId)).toHaveLength(1);
  });
});
