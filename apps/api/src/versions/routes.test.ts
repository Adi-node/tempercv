import {
  EditorVersionResponseSchema,
  ParseBackSchema,
  type ResumeProfile,
  VersionListResponseSchema,
} from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { memoryAuthStore } from '../auth/memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE } from '../auth/session';
import { PdfBusyError, type PdfRenderer } from '../export/pdf';
import { memorySuggestionsStore } from '../improve/store';
import { profileContentHash } from '../profile/build';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import { memoryUsageStore } from '../roast/limits';
import { memoryRoastRunsStore } from '../roast/memory-runs-store';
import { createRoastProgressTracker } from '../roast/progress';
import { memoryVersionsStore } from './memory-versions-store';

const PROFILE: ResumeProfile = {
  sections: [
    {
      kind: 'projects',
      title: 'Projects',
      items: [
        {
          id: 'projects:1',
          heading: 'App',
          subheading: null,
          dates: null,
          bullets: ['Built an API'],
        },
      ],
    },
    { kind: 'skills', title: 'Skills', items: [] },
  ],
  contact: { name: null, email: null, phone: null, links: [] },
  warnings: [],
};

async function setup(renderPdf: PdfRenderer = async () => new Uint8Array()) {
  const authStore = memoryAuthStore();
  const resumes = memoryResumesStore();
  const versions = memoryVersionsStore();
  const runs = memoryRoastRunsStore();
  const signIn = async (who: string) => {
    const user = await authStore.upsertUserByGoogleId(
      `g-${who}`,
      `${who}@test.invalid`,
    );
    const token = newToken();
    await authStore.createSession(
      user.id,
      hashToken(token),
      new Date(Date.now() + 60_000),
    );
    return { user, cookie: `${SESSION_COOKIE}=${token}` };
  };
  const owner = await signIn('owner');
  const resume = await resumes.createResume(owner.user.id, 'cv', {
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
  const app = createApp(undefined, undefined, undefined, undefined, undefined, {
    authStore,
    resumes,
    versions,
    runs,
    suggestions: memorySuggestionsStore(),
    renderPdf,
  });
  const url = `/api/resumes/${resume.id}/versions`;
  const read = async (id: string) =>
    EditorVersionResponseSchema.parse(
      (await request(app).get(`${url}/${id}`).set('Cookie', owner.cookie)).body,
    );
  return { app, url, read, owner, signIn, runs, baseId: base.id };
}

describe('editor version routes (P3.1)', () => {
  it('saves reordered and hidden sections, and refuses a stale save', async () => {
    const { app, url, read, owner, baseId } = await setup();
    const before = await read(baseId);
    const sections = [
      { ...before.sections[1], hidden: true },
      before.sections[0],
    ];
    const put = (baseHash: string) =>
      request(app)
        .put(`${url}/${baseId}`)
        .set('Cookie', owner.cookie)
        .send({ sections, baseHash });

    const saved = await put(before.version.contentHash);
    expect(saved.status).toBe(200);
    const after = await read(baseId);
    expect(after.sections).toEqual(sections);
    expect(after.version.contentHash).toBe(saved.body.contentHash);

    expect((await put(before.version.contentHash)).status).toBe(409);
  });

  it('rejects a body that is not a list of sections', async () => {
    const { app, url, owner, baseId } = await setup();
    const res = await request(app)
      .put(`${url}/${baseId}`)
      .set('Cookie', owner.cookie)
      .send({ sections: [{ kind: 'nope' }], baseHash: 'x' });
    expect(res.status).toBe(400);
  });

  it('copies the base in full; editing the copy leaves the base alone', async () => {
    const { app, url, read, owner, baseId } = await setup();
    const copy = await request(app).post(url).set('Cookie', owner.cookie);
    expect(copy.status).toBe(201);
    const copied = await read(copy.body.id);
    expect(copied.sections).toEqual(PROFILE.sections);
    await request(app)
      .put(`${url}/${copy.body.id}`)
      .set('Cookie', owner.cookie)
      .send({ sections: [], baseHash: copied.version.contentHash });
    expect((await read(baseId)).sections).toEqual(PROFILE.sections);
    const list = await request(app).get(url).set('Cookie', owner.cookie);
    expect(
      VersionListResponseSchema.parse(list.body).versions.map((v) => v.isBase),
    ).toEqual([true, false]);
  });

  it('serves the latest roast findings, on a copy too', async () => {
    const { app, url, read, owner, runs, baseId } = await setup();
    const { run } = await runs.createRun(baseId, 'h', 'v1');
    await runs.completeRun(run.id, {
      ratings: {
        impact: 'ok',
        clarity: 'ok',
        relevance: 'ok',
        structure: 'ok',
      },
      verdict: 'v',
      strengths: [],
      findings: [
        {
          check: 'c',
          category: 'content',
          severity: 'minor',
          quote: 'Built an API',
          itemRef: 'projects:1',
          neutralReason: 'No result given.',
          fixDirection: 'Say what it did.',
        },
      ],
    });
    expect((await read(baseId)).findings).toHaveLength(1);
    const copy = await request(app).post(url).set('Cookie', owner.cookie);
    expect((await read(copy.body.id)).findings).toHaveLength(1);
  });

  it('exports the saved version as a PDF of the template, owner only', async () => {
    const printed: string[] = [];
    const { app, url, owner, signIn, baseId } = await setup(async (html) => {
      printed.push(html);
      return new TextEncoder().encode('%PDF-fake');
    });
    const res = await request(app)
      .get(`${url}/${baseId}/pdf`)
      .set('Cookie', owner.cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="resume.pdf"',
    );
    expect(printed[0]).toContain('Built an API');
    // P3.8: these bytes are no PDF, so our parser rejects them — reported in
    // the header, and the file is still sent.
    const report = ParseBackSchema.parse(
      JSON.parse(decodeURIComponent(String(res.headers['x-parse-back']))),
    );
    expect(report).toMatchObject({ status: 'failed', found: 0 });
    expect(report.missing.length).toBe(report.total);

    const other = await signIn('other');
    const denied = await request(app)
      .get(`${url}/${baseId}/pdf`)
      .set('Cookie', other.cookie);
    expect(denied.status).toBe(404);
    expect(printed).toHaveLength(1);
  });

  it.each([
    [new PdfBusyError(), 503],
    [new Error('chromium died'), 500],
  ])('says so when the PDF cannot be built (%s)', async (failure, status) => {
    const { app, url, owner, baseId } = await setup(async () => {
      throw failure;
    });
    const res = await request(app)
      .get(`${url}/${baseId}/pdf`)
      .set('Cookie', owner.cookie);
    expect(res.status).toBe(status);
    expect(res.body.message).toMatch(/PDF/);
  });

  it("answers 404 for another user's resume and 401 signed out", async () => {
    const { app, url, signIn, baseId } = await setup();
    const other = await signIn('other');
    const res = await request(app)
      .get(`${url}/${baseId}`)
      .set('Cookie', other.cookie);
    expect(res.status).toBe(404);
    expect((await request(app).get(url)).status).toBe(401);
  });
});

describe('editor routes beside the rest of the app (P3.9)', () => {
  it('returns the links matched to each entry', async () => {
    const versions = memoryVersionsStore();
    const resumes = memoryResumesStore();
    const authStore = memoryAuthStore();
    const user = await authStore.upsertUserByGoogleId('g', 'g@test.invalid');
    const token = newToken();
    await authStore.createSession(
      user.id,
      hashToken(token),
      new Date(Date.now() + 60_000),
    );
    const resume = await resumes.createResume(user.id, 'cv', {
      pages: [{ number: 1, lines: [] }],
      text: '',
      links: [],
      warnings: [],
    });
    const url = 'https://github.com/test-person/widget';
    const profile: ResumeProfile = {
      ...PROFILE,
      sections: [
        {
          ...PROFILE.sections[0],
          items: [{ ...PROFILE.sections[0].items[0], heading: 'Widget App' }],
        } as ResumeProfile['sections'][number],
      ],
      contact: { ...PROFILE.contact, links: [{ label: 'Widget App', url }] },
    };
    const base = await versions.createBaseVersion(resume.id, profile, 'h');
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
        suggestions: memorySuggestionsStore(),
        renderPdf: async () => new Uint8Array(),
      },
    );
    const res = await request(app)
      .get(`/api/resumes/${resume.id}/versions/${base.id}`)
      .set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
    expect(res.body.sections[0].items[0].links).toEqual([url]);
  });

  it('saves more than 128kb with the roast routes mounted before', async () => {
    const authStore = memoryAuthStore();
    const resumes = memoryResumesStore();
    const versions = memoryVersionsStore();
    const runs = memoryRoastRunsStore();
    const user = await authStore.upsertUserByGoogleId('g', 'g@test.invalid');
    const token = newToken();
    await authStore.createSession(
      user.id,
      hashToken(token),
      new Date(Date.now() + 60_000),
    );
    const resume = await resumes.createResume(user.id, 'cv', {
      pages: [{ number: 1, lines: [] }],
      text: '',
      links: [],
      warnings: [],
    });
    const base = await versions.createBaseVersion(resume.id, PROFILE, 'h');
    const app = createApp(
      undefined,
      undefined,
      undefined,
      undefined,
      {
        authStore,
        resumes,
        versions,
        runs,
        usage: memoryUsageStore(),
        tracker: createRoastProgressTracker(),
        start: async () => ({ kind: 'not_found' }),
        applyTone: async () => {},
      },
      {
        authStore,
        resumes,
        versions,
        runs,
        suggestions: memorySuggestionsStore(),
        renderPdf: async () => new Uint8Array(),
      },
    );
    const sections = [
      {
        ...PROFILE.sections[0],
        items: [
          {
            ...PROFILE.sections[0]?.items[0],
            bullets: Array.from({ length: 100 }, () => 'x'.repeat(1600)),
          },
        ],
      },
    ];
    expect(JSON.stringify(sections).length).toBeGreaterThan(128 * 1024);
    const res = await request(app)
      .put(`/api/resumes/${resume.id}/versions/${base.id}`)
      .set('Cookie', `${SESSION_COOKIE}=${token}`)
      .send({ sections, baseHash: 'h' });
    expect(res.status).toBe(200);
  });
});
