import { RoastRunResponseSchema } from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { memoryAuthStore } from '../auth/memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE } from '../auth/session';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import { memoryUsageStore } from './limits';
import { memoryRoastRunsStore } from './memory-runs-store';
import { createRoastProgressTracker } from './progress';
import type { RoastMount } from './routes';
import type { StartRoastRequest, StartRoastResult } from './run';
import type { CompletedRoast } from './runs-store';

const PARSE = {
  pages: [{ number: 1, lines: ['EDUCATION B.Tech', 'SKILLS Python'] }],
  text: 'EDUCATION B.Tech\nSKILLS Python',
  links: [],
  warnings: [],
};

const COMPLETED: CompletedRoast = {
  ratings: {
    impact: 'ok',
    clarity: 'strong',
    relevance: 'strong',
    structure: 'weak',
  },
  verdict: 'The resume reads clearly, but missing dates hold it back.',
  strengths: ['No typos were flagged'],
  findings: [
    {
      check: 'text.dates',
      category: 'missing_information',
      severity: 'major',
      quote: 'Intern — Resume Roaster',
      itemRef: 'experience:1',
      neutralReason: 'The internship entry has no dates.',
      fixDirection: "Add the internship's start and end months.",
    },
    {
      check: 'structure.page_count',
      category: 'formatting',
      severity: 'minor',
      // The engine maps null → '' at the report stage (P2.4), so a
      // stored structural finding always carries the empty string.
      quote: '',
      itemRef: null,
      neutralReason: 'The resume spans three pages.',
      fixDirection: 'Trim to one page, or two at most.',
    },
  ],
};

/**
 * The route's seam: `start`/`applyTone` are scriptable fakes (the real
 * startRoast/ensureTone are proven against fakes of their own in
 * run.test.ts); everything else — auth, ownership, the runs store,
 * the tracker, the SSE reader, the response validation — is the real
 * route code under test.
 */
async function signedInRoastApp(
  opts: {
    /** Scripted `start` results, shifted per call — mutable by reference. */
    script?: StartRoastResult[];
    applyTone?: (
      runId: string,
      tone: 'gentle' | 'honest' | 'savage',
    ) => Promise<void>;
  } = {},
): Promise<{
  app: ReturnType<typeof createApp>;
  runs: ReturnType<typeof memoryRoastRunsStore>;
  usage: ReturnType<typeof memoryUsageStore>;
  tracker: ReturnType<typeof createRoastProgressTracker>;
  script: StartRoastResult[];
  startCalls: StartRoastRequest[];
  toneCalls: Array<{ runId: string; tone: string }>;
  resumeId: string;
  versionId: string;
  userId: string;
  cookie: string;
  otherCookie: string;
}> {
  const authStore = memoryAuthStore();
  const resumes = memoryResumesStore();
  const versions = memoryVersionsStore();
  const runs = memoryRoastRunsStore();
  const usage = memoryUsageStore();
  const tracker = createRoastProgressTracker();
  const startCalls: StartRoastRequest[] = [];
  const toneCalls: Array<{ runId: string; tone: string }> = [];
  const script: StartRoastResult[] = opts.script ?? [];

  const mount: RoastMount = {
    authStore,
    resumes,
    versions,
    runs,
    usage,
    tracker,
    start: async (req) => {
      startCalls.push(req);
      if (script.length > 0) {
        return script.shift() as StartRoastResult;
      }
      return { kind: 'not_found' };
    },
    applyTone:
      opts.applyTone ??
      (async (runId, tone) => {
        toneCalls.push({ runId, tone });
      }),
  };
  const app = createApp(
    undefined,
    { store: authStore, google: null, webOrigin: 'http://localhost:5173' },
    {
      store: resumes,
      authStore,
      onUploaded: async () => {},
      onEvidence: async () => {},
      versions,
    },
    undefined,
    mount,
  );

  const user = await authStore.upsertUserByGoogleId('g-roast', 'a@example.com');
  const token = newToken();
  await authStore.createSession(
    user.id,
    hashToken(token),
    new Date(Date.now() + 60_000),
  );
  const other = await authStore.upsertUserByGoogleId(
    'g-other',
    'b@example.com',
  );
  const otherToken = newToken();
  await authStore.createSession(
    other.id,
    hashToken(otherToken),
    new Date(Date.now() + 60_000),
  );

  const rec = await resumes.createResume(user.id, 'r', PARSE);
  await resumes.setProfileStatus(rec.id, 'ready', null);
  const version = await versions.createBaseVersion(
    rec.id,
    {
      sections: [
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
      ],
      contact: { name: null, email: null, phone: null, links: [] },
      warnings: [],
    },
    'hash',
  );

  return {
    app,
    runs,
    usage,
    tracker,
    script,
    startCalls,
    toneCalls,
    resumeId: rec.id,
    versionId: version.id,
    userId: user.id,
    cookie: `${SESSION_COOKIE}=${token}`,
    otherCookie: `${SESSION_COOKIE}=${otherToken}`,
  };
}

/** A real complete run row in the memory store, for read/tone/SSE tests. */
async function completedRunIn(
  s: Awaited<ReturnType<typeof signedInRoastApp>>,
): Promise<string> {
  const { run } = await s.runs.createRun(
    s.versionId,
    'hash-a',
    'roast/education@v1',
  );
  await s.runs.completeRun(run.id, COMPLETED);
  return run.id;
}

describe('POST /api/resumes/:id/roast', () => {
  it('is 401 without a session, 404 for a bad id or a foreign resume', async () => {
    const s = await signedInRoastApp();
    const noAuth = await request(s.app).post(
      `/api/resumes/${s.resumeId}/roast`,
    );
    expect(noAuth.status).toBe(401);

    const badId = await request(s.app)
      .post('/api/resumes/not-a-uuid/roast')
      .set('Cookie', s.cookie);
    expect(badId.status).toBe(404);

    const foreign = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.otherCookie);
    expect(foreign.status).toBe(404);
    expect(s.startCalls).toHaveLength(0);
  });

  it('rejects an invalid body with one human line', async () => {
    const s = await signedInRoastApp();
    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.cookie)
      .send({ tone: 'brutal' });
    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toContain('tone');
    expect(s.startCalls).toHaveLength(0);
  });

  it('passes tone and trimmed JD through to the engine and answers 201 on start', async () => {
    const { run } = await (await signedInRoastApp()).runs.createRun(
      'v',
      'h',
      'p',
    );
    const s = await signedInRoastApp({
      script: [{ kind: 'started', run, done: Promise.resolve() }],
    });
    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.cookie)
      .send({ tone: 'savage', jdText: '  Backend engineer, Postgres.  ' });
    expect(res.status).toBe(201);
    RoastRunResponseSchema.parse(res.body);
    expect(s.startCalls[0]?.tone).toBe('savage');
    expect(s.startCalls[0]?.jdText).toBe('Backend engineer, Postgres.');
  });

  it('maps not_ready to 409 and the daily limit to 429 with the honest line', async () => {
    const s = await signedInRoastApp({
      script: [{ kind: 'not_ready' }, { kind: 'limit', used: 3, limit: 3 }],
    });
    const notReady = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.cookie)
      .send({});
    expect(notReady.status).toBe(409);
    expect((notReady.body as { message: string }).message).toContain('profile');

    const limited = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.cookie)
      .send({});
    expect(limited.status).toBe(429);
    expect((limited.body as { message: string }).message).toContain('3 of 3');
  });

  it('serves a cached run as 200 with the free flag and the report', async () => {
    const s = await signedInRoastApp();
    const runId = await completedRunIn(s);
    const run = await s.runs.getRun(runId);
    if (run === null) {
      throw new Error('fixture run went missing');
    }
    s.script.push({ kind: 'cached', run });
    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.cookie)
      .send({});
    expect(res.status).toBe(200);
    const body = RoastRunResponseSchema.parse(res.body);
    expect(body.run.cached).toBe(true);
    expect(body.report?.findings).toHaveLength(2);
  });

  it('recovers a stale run: fails it, refunds the slot, starts fresh', async () => {
    const s = await signedInRoastApp();
    // The stale run lives in the DB (running) but NOT in the tracker —
    // its engine died with its process.
    const { run: staleRun } = await s.runs.createRun(s.versionId, 'h-old', 'p');
    const freshId = 'f4a0a067-5e6f-4a7b-9c2d-445566778899';
    s.script.push(
      { kind: 'running', run: staleRun },
      {
        kind: 'started',
        run: { ...staleRun, id: freshId },
        done: Promise.resolve(),
      },
    );
    // The crashed run had consumed a slot before it died.
    const today = new Date().toISOString().slice(0, 10);
    await s.usage.consumeRoast(s.userId, today, 3);
    expect([...s.usage.counts.values()][0]).toBe(1);

    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast`)
      .set('Cookie', s.cookie)
      .send({});
    expect(res.status).toBe(201);
    // The engine was asked twice: the stale join, then the fresh start.
    expect(s.startCalls).toHaveLength(2);
    // The stale run is now honestly failed, and its slot came back.
    expect((await s.runs.getRun(staleRun.id))?.status).toBe('failed');
    expect([...s.usage.counts.values()][0]).toBe(0);
  });
});

describe('GET /api/resumes/:id/roast/:runId', () => {
  it('answers 401/404/foreign-run and 200 with live progress for the owner', async () => {
    const s = await signedInRoastApp();
    const runId = await completedRunIn(s);

    const noAuth = await request(s.app).get(
      `/api/resumes/${s.resumeId}/roast/${runId}`,
    );
    expect(noAuth.status).toBe(401);

    const foreign = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/${runId}`)
      .set('Cookie', s.otherCookie);
    expect(foreign.status).toBe(404);

    const badRun = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/not-a-uuid`)
      .set('Cookie', s.cookie);
    expect(badRun.status).toBe(404);

    const res = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/${runId}`)
      .set('Cookie', s.cookie);
    expect(res.status).toBe(200);
    const body = RoastRunResponseSchema.parse(res.body);
    expect(body.report?.verdict).toContain('missing dates');
    // The read-path top pick: major before minor, by id.
    expect(body.report?.topFindingIds).toHaveLength(2);
    expect(body.report?.topFindingIds[0]).toBe(body.report?.findings[0].id);
  });

  it('carries the live stage for a running run', async () => {
    const s = await signedInRoastApp();
    const { run } = await s.runs.createRun(s.versionId, 'h2', 'p');
    s.tracker.set(run.id, {
      stage: 'sections',
      message: 'Analyzing each section of your resume…',
      sectionsTotal: 2,
      sectionsDone: [0],
    });
    const res = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/${run.id}`)
      .set('Cookie', s.cookie);
    expect(res.status).toBe(200);
    const body = RoastRunResponseSchema.parse(res.body);
    expect(body.progress?.sectionsDone).toEqual([0]);
    expect(body.report).toBeUndefined();
  });
});

describe('GET /api/resumes/:id/roast/:runId/events (SSE)', () => {
  function streamBody(res: request.Response): string {
    return res.body as unknown as string;
  }

  it('closes with the interrupted line for a run whose engine is gone', async () => {
    const s = await signedInRoastApp();
    const { run } = await s.runs.createRun(s.versionId, 'h3', 'p');
    // DB says running; the tracker says nothing — the process died.

    const res = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/${run.id}/events`)
      .set('Cookie', s.cookie)
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => cb(null, data));
      });

    expect(res.status).toBe(200);
    expect(streamBody(res)).toContain('"stage":"interrupted"');
    expect(streamBody(res)).toContain('interrupted');
  });

  it('streams the live stage, then the done line when the run completes', async () => {
    const s = await signedInRoastApp();
    const { run } = await s.runs.createRun(s.versionId, 'h4', 'p');
    s.tracker.set(run.id, {
      stage: 'sections',
      message: 'Analyzing each section of your resume…',
      sectionsTotal: 2,
      sectionsDone: [],
    });
    // The engine finishes shortly after the stream opens.
    setTimeout(() => {
      void s.runs.completeRun(run.id, COMPLETED);
      s.tracker.delete(run.id);
    }, 150);

    const res = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/${run.id}/events`)
      .set('Cookie', s.cookie)
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => cb(null, data));
      });

    expect(res.status).toBe(200);
    const body = streamBody(res);
    expect(body).toContain('event: progress');
    expect(body).toContain('"stage":"sections"');
    expect(body).toContain('"status":"complete"');
    expect(body).toContain('The roast is ready.');
    // The server ends the response on its own — supertest resolving
    // here is exactly that close.
  });

  it('answers 401 without a session and 404 for a foreign resume', async () => {
    const s = await signedInRoastApp();
    const { run } = await s.runs.createRun(s.versionId, 'h5', 'p');

    const noAuth = await request(s.app).get(
      `/api/resumes/${s.resumeId}/roast/${run.id}/events`,
    );
    expect(noAuth.status).toBe(401);

    const foreign = await request(s.app)
      .get(`/api/resumes/${s.resumeId}/roast/${run.id}/events`)
      .set('Cookie', s.otherCookie);
    expect(foreign.status).toBe(404);
  });
});

describe('POST /api/resumes/:id/roast/:runId/tone', () => {
  it('is 401/404 by the usual guards, and 400 for a bad tone', async () => {
    const s = await signedInRoastApp();
    const runId = await completedRunIn(s);

    const noAuth = await request(s.app).post(
      `/api/resumes/${s.resumeId}/roast/${runId}/tone`,
    );
    expect(noAuth.status).toBe(401);

    const badTone = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast/${runId}/tone`)
      .set('Cookie', s.cookie)
      .send({ tone: 'brutal' });
    expect(badTone.status).toBe(400);
    expect(s.toneCalls).toHaveLength(0);
  });

  it('refuses a running run with 409 — the tone needs a complete roast', async () => {
    const s = await signedInRoastApp();
    const { run } = await s.runs.createRun(s.versionId, 'h6', 'p');
    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast/${run.id}/tone`)
      .set('Cookie', s.cookie)
      .send({ tone: 'savage' });
    expect(res.status).toBe(409);
    expect(s.toneCalls).toHaveLength(0);
  });

  it('applies the tone and returns the updated run', async () => {
    const s = await signedInRoastApp();
    const runId = await completedRunIn(s);
    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast/${runId}/tone`)
      .set('Cookie', s.cookie)
      .send({ tone: 'savage' });
    expect(res.status).toBe(200);
    const body = RoastRunResponseSchema.parse(res.body);
    expect(body.run.status).toBe('complete');
    expect(s.toneCalls).toEqual([{ runId, tone: 'savage' }]);
  });

  it('answers 503 with the honest line when the rewrite fails', async () => {
    const s = await signedInRoastApp({
      applyTone: async () => {
        throw new Error('capacity');
      },
    });
    const runId = await completedRunIn(s);
    const res = await request(s.app)
      .post(`/api/resumes/${s.resumeId}/roast/${runId}/tone`)
      .set('Cookie', s.cookie)
      .send({ tone: 'gentle' });
    expect(res.status).toBe(503);
    expect((res.body as { message: string }).message).toContain(
      'honest wording stands',
    );
  });
});
