import type { EvidenceStatus, ParsedResume } from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { memoryAuthStore } from '../auth/memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE } from '../auth/session';
import { memoryResumesStore } from '../resumes/memory-resumes-store';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import { memoryEvidenceStore } from './memory-evidence-store';
import type { EvidenceMount } from './routes';

async function signedInEvidenceApp(opts: {
  onRefresh?: EvidenceMount['onRefresh'];
}): Promise<{
  app: ReturnType<typeof createApp>;
  resumes: ReturnType<typeof memoryResumesStore>;
  evidence: ReturnType<typeof memoryEvidenceStore>;
  cookie: string;
  otherCookie: string;
  resumeId: string;
}> {
  const authStore = memoryAuthStore();
  const resumes = memoryResumesStore();
  const evidence = memoryEvidenceStore();

  const user = await authStore.upsertUserByGoogleId(
    'g-evidence',
    'a@example.com',
  );
  const other = await authStore.upsertUserByGoogleId(
    'g-other',
    'b@example.com',
  );
  const token = newToken();
  const otherToken = newToken();
  await authStore.createSession(
    user.id,
    hashToken(token),
    new Date(Date.now() + 60_000),
  );
  await authStore.createSession(
    other.id,
    hashToken(otherToken),
    new Date(Date.now() + 60_000),
  );

  const parse: ParsedResume = {
    pages: [{ number: 1, lines: ['github.com/sample-student'] }],
    text: 'github.com/sample-student',
    links: [
      { url: 'https://github.com/sample-student', text: 'GitHub', page: 1 },
    ],
    warnings: [],
  };
  const record = await resumes.createResume(user.id, 'Evidence test', parse);
  const resumeId = record.id;

  const app = createApp(
    undefined,
    { store: authStore, google: null, webOrigin: 'http://localhost:5173' },
    { store: resumes, authStore, versions: memoryVersionsStore() },
    { store: evidence, authStore, resumes, onRefresh: opts.onRefresh },
  );

  return {
    app,
    resumes,
    evidence,
    cookie: `${SESSION_COOKIE}=${token}`,
    otherCookie: `${SESSION_COOKIE}=${otherToken}`,
    resumeId,
  };
}

function statusOf(overrides: Partial<EvidenceStatus>): EvidenceStatus {
  return {
    github: { state: 'done', message: null },
    leetcode: { state: 'skipped', message: null },
    codeforces: { state: 'skipped', message: null },
    ...overrides,
  };
}

describe('GET /api/resumes/:id/evidence', () => {
  it('returns the status map and the tagged rows for the owner', async () => {
    const { app, resumes, evidence, cookie, resumeId } =
      await signedInEvidenceApp({});
    await resumes.setEvidenceStatus(resumeId, statusOf({}));
    await evidence.replaceSourceItems(resumeId, 'github', [
      {
        kind: 'fetch_error',
        data: {
          source: 'github',
          target: 'sample-student',
          message: 'The GitHub profile could not be checked (not found).',
        },
      },
    ]);

    const res = await request(app)
      .get(`/api/resumes/${resumeId}/evidence`)
      .set('Cookie', cookie);

    expect(res.status).toBe(200);
    expect(res.body.resume.id).toBe(resumeId);
    expect(res.body.evidenceStatus.github.state).toBe('done');
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].source).toBe('github');
    expect(res.body.items[0].kind).toBe('fetch_error');
  });

  it('allows a null status for resumes that predate the pipeline', async () => {
    const { app, cookie, resumeId } = await signedInEvidenceApp({});

    const res = await request(app)
      .get(`/api/resumes/${resumeId}/evidence`)
      .set('Cookie', cookie);

    expect(res.status).toBe(200);
    expect(res.body.evidenceStatus).toBeNull();
    expect(res.body.items).toEqual([]);
  });

  it('is 401 without a session and 404 for another user resume', async () => {
    const { app, cookie, otherCookie, resumeId } = await signedInEvidenceApp(
      {},
    );

    const noAuth = await request(app).get(`/api/resumes/${resumeId}/evidence`);
    expect(noAuth.status).toBe(401);

    const notOwned = await request(app)
      .get(`/api/resumes/${resumeId}/evidence`)
      .set('Cookie', otherCookie);
    expect(notOwned.status).toBe(404);

    const notAUuid = await request(app)
      .get('/api/resumes/not-a-uuid/evidence')
      .set('Cookie', cookie);
    expect(notAUuid.status).toBe(404);
  });
});

describe('POST /api/resumes/:id/evidence/refresh', () => {
  it('calls the enqueue hook and answers with the fresh status', async () => {
    // The real hook (the evidence system) writes the initial status map;
    // this stub mirrors that so the response read-back is meaningful.
    const onRefresh = vi.fn(async (resumeId: string) => {
      await resumes.setEvidenceStatus(resumeId, {
        github: { state: 'pending', message: null },
        leetcode: { state: 'skipped', message: null },
        codeforces: { state: 'skipped', message: null },
      });
    });
    const { app, resumes, cookie, resumeId } = await signedInEvidenceApp({
      onRefresh,
    });

    const res = await request(app)
      .post(`/api/resumes/${resumeId}/evidence/refresh`)
      .set('Cookie', cookie);

    expect(res.status).toBe(200);
    expect(onRefresh).toHaveBeenCalledWith(resumeId);
    expect(res.body.evidenceStatus.github.state).toBe('pending');
    expect(res.body.evidenceStatus.leetcode.state).toBe('skipped');
  });

  it('answers 503 with a human message when the worker is offline', async () => {
    const onRefresh = async (): Promise<void> => {
      throw new Error('worker offline');
    };
    const { app, cookie, resumeId } = await signedInEvidenceApp({
      onRefresh,
    });

    const res = await request(app)
      .post(`/api/resumes/${resumeId}/evidence/refresh`)
      .set('Cookie', cookie);

    expect(res.status).toBe(503);
    expect(res.body.message).toContain('could not be started');
  });

  it('answers 503 when refresh is not wired in this build', async () => {
    const { app, cookie, resumeId } = await signedInEvidenceApp({});

    const res = await request(app)
      .post(`/api/resumes/${resumeId}/evidence/refresh`)
      .set('Cookie', cookie);

    expect(res.status).toBe(503);
  });

  it('is owner-checked', async () => {
    const onRefresh = vi.fn(async () => {});
    const { app, otherCookie, resumeId } = await signedInEvidenceApp({
      onRefresh,
    });

    const res = await request(app)
      .post(`/api/resumes/${resumeId}/evidence/refresh`)
      .set('Cookie', otherCookie);

    expect(res.status).toBe(404);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('GET /api/resumes/:id/evidence/events (SSE)', () => {
  it('streams the current terminal status once and closes', async () => {
    const { app, resumes, cookie, resumeId } = await signedInEvidenceApp({});
    await resumes.setEvidenceStatus(resumeId, statusOf({}));

    const res = await request(app)
      .get(`/api/resumes/${resumeId}/evidence/events`)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((res, cb) => {
        // Collect the raw streamed body.
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => cb(null, data));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    const body = res.body as unknown as string;
    expect(body).toContain('event: status');
    expect(body).toContain('"github":{"state":"done"');
    // A terminal map means the server ends the response on its own —
    // supertest resolving here is exactly that close.
  });

  it('closes immediately for a pre-pipeline resume (null status)', async () => {
    const { app, cookie, resumeId } = await signedInEvidenceApp({});

    const res = await request(app)
      .get(`/api/resumes/${resumeId}/evidence/events`)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => cb(null, data));
      });

    expect(res.status).toBe(200);
    expect(res.body as unknown as string).toContain('"evidenceStatus":null');
  });

  it('streams until every source is terminal', async () => {
    const { app, resumes, cookie, resumeId } = await signedInEvidenceApp({});
    // Start non-terminal, then flip to terminal from outside.
    await resumes.setEvidenceStatus(
      resumeId,
      statusOf({ github: { state: 'pending', message: null } }),
    );
    setTimeout(() => {
      void resumes.setEvidenceSource(resumeId, 'github', {
        state: 'done',
        message: null,
      });
    }, 150);

    const res = await request(app)
      .get(`/api/resumes/${resumeId}/evidence/events`)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => cb(null, data));
      });

    expect(res.status).toBe(200);
    const body = res.body as unknown as string;
    // The initial event plus the updated one, then the server closed.
    expect(body).toContain('"github":{"state":"pending"');
    expect(body).toContain('"github":{"state":"done"');
  });

  it('is 401 without a session and 404 for another user resume', async () => {
    const { app, resumes, cookie, otherCookie, resumeId } =
      await signedInEvidenceApp({});
    await resumes.setEvidenceStatus(resumeId, statusOf({}));

    const noAuth = await request(app).get(
      `/api/resumes/${resumeId}/evidence/events`,
    );
    expect(noAuth.status).toBe(401);

    const notOwned = await request(app)
      .get(`/api/resumes/${resumeId}/evidence/events`)
      .set('Cookie', otherCookie);
    expect(notOwned.status).toBe(404);

    // Sanity: the owner's stream works so the 401/404 are not accidents.
    const owned = await request(app)
      .get(`/api/resumes/${resumeId}/evidence/events`)
      .set('Cookie', cookie);
    expect(owned.status).toBe(200);
  });
});
