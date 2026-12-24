import {
  type ResumeProfile,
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
      runs: memoryRoastRunsStore(),
      suggestions,
    },
    {
      authStore,
      resumes,
      versions,
      evidence: memoryEvidenceStore(),
      suggestions,
      usage,
      llm,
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
    resumeId: resume.id,
    versions,
    baseId: base.id,
  };
}

describe('improve one bullet (P3.3)', () => {
  it('suggests, keeps only real facts, and costs one slot once', async () => {
    const t = await setup();
    const first = await t.improve();
    expect(first.status).toBe(200);
    expect(first.body.used).toBe(1);
    expect(first.body.suggestion.suggestedText).toBe(GOOD.suggestedText);
    expect(first.body.suggestion.factsUsed).toEqual([BULLET]);

    const again = await t.improve();
    expect(again.body.suggestion.id).toBe(first.body.suggestion.id);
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
    expect(await t.state()).toMatchObject({ suggestion: null, used: 0 });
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
    let id = (await t.improve()).body.suggestion.id;
    for (let i = 1; i < 20; i++) {
      const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/another`);
      expect(res.status).toBe(200);
      id = res.body.suggestion.id;
    }
    const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/another`);
    expect(res.status).toBe(429);
    // The open one survives a refused "Try another".
    expect((await t.state()).suggestion?.id).toBe(id);
    expect(t.calls[1].user).toContain('AVOID REPEATING:');
  });

  it('fills answers on accept and, on a copy, writes the profile', async () => {
    const t = await setup();
    const copy = (await t.post(t.root)).body.id as string;
    const id = (await t.improve(BULLET, copy)).body.suggestion.id;
    const res = await t.post(`${t.at(copy)}/suggestions/${id}/accept`, {
      answers: { '[X users]': '200', '[X ms]': '9' },
    });
    expect(res.body.text).toBe('Built a REST API in Node.js serving 200 users');
    expect(await t.bullets(t.baseId)).toEqual([res.body.text, OTHER]);
    // The editor applies the copy's own text.
    expect(await t.bullets(copy)).toEqual([BULLET, OTHER]);
    expect((await t.state(copy)).suggestion).toBeNull();
  });

  it('keeps an unanswered placeholder and rejects on request', async () => {
    const t = await setup();
    const id = (await t.improve()).body.suggestion.id;
    const res = await t.post(`${t.at(t.baseId)}/suggestions/${id}/accept`, {
      answers: {},
    });
    expect(res.body.text).toBe(GOOD.suggestedText);
    const next = (await t.improve(OTHER)).body.suggestion.id;
    await t.post(`${t.at(t.baseId)}/suggestions/${next}/reject`);
    expect(t.suggestions.rows.at(-1)?.status).toBe('rejected');
  });

  it('marks the suggestion stale when its bullet is edited', async () => {
    const t = await setup();
    const id = (await t.improve()).body.suggestion.id;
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
