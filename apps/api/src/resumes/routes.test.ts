import { readFileSync } from 'node:fs';
import {
  type ResumeProfile,
  ResumeProfileResponseSchema,
  ResumeUploadResponseSchema,
  UploadErrorResponseSchema,
} from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { memoryAuthStore } from '../auth/memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE } from '../auth/session';
import { memoryVersionsStore } from '../versions/memory-versions-store';
import { memoryResumesStore } from './memory-resumes-store';
import { looksLikePdf, MAX_UPLOAD_BYTES, titleFromFilename } from './routes';

const FIXTURES = new URL('../../fixtures/', import.meta.url);

function fixture(name: string): Buffer {
  return readFileSync(new URL(name, FIXTURES));
}

async function signedInApp(
  onUploaded?: (resumeId: string) => Promise<void>,
  onEvidence?: (resumeId: string) => Promise<void>,
): Promise<{
  app: ReturnType<typeof createApp>;
  resumes: ReturnType<typeof memoryResumesStore>;
  versions: ReturnType<typeof memoryVersionsStore>;
  userId: string;
  cookie: string;
  otherCookie: string;
  uploaded: string[];
  evidenceQueued: string[];
}> {
  const authStore = memoryAuthStore();
  const resumes = memoryResumesStore();
  const versions = memoryVersionsStore();
  const uploaded: string[] = [];
  const evidenceQueued: string[] = [];
  const app = createApp(
    undefined,
    {
      store: authStore,
      // google: null keeps sign-in unconfigured — upload never needs it.
      google: null,
      webOrigin: 'http://localhost:5173',
    },
    {
      store: resumes,
      authStore,
      onUploaded:
        onUploaded ??
        (async (resumeId: string) => {
          uploaded.push(resumeId);
        }),
      onEvidence:
        onEvidence ??
        (async (resumeId: string) => {
          evidenceQueued.push(resumeId);
        }),
      versions,
    },
  );
  const user = await authStore.upsertUserByGoogleId(
    'g-upload',
    'a@example.com',
  );
  const token = newToken();
  await authStore.createSession(
    user.id,
    hashToken(token),
    new Date(Date.now() + 60_000),
  );
  // A second, unrelated user — the cross-user ownership test (P1.8 review)
  // uses the same store, mirroring the evidence routes' helper.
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
  return {
    app,
    resumes,
    versions,
    userId: user.id,
    cookie: `${SESSION_COOKIE}=${token}`,
    otherCookie: `${SESSION_COOKIE}=${otherToken}`,
    uploaded,
    evidenceQueued,
  };
}

describe('POST /api/resumes', () => {
  it('parses a real upload, stores the row and returns ordered text, links and warnings', async () => {
    const { app, resumes, userId, cookie, uploaded, evidenceQueued } =
      await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('sample-resume.pdf'), {
        filename: 'sample resume.pdf',
      });

    expect(res.status).toBe(201);
    const body = ResumeUploadResponseSchema.parse(res.body);
    expect(body.resume.title).toBe('sample resume');
    expect(body.profileStatus).toBe('pending');
    expect(body.parse.pages[0].lines[0]).toBe('Sample Student');
    expect(body.parse.warnings.map((w) => w.kind)).toContain('scrambled_order');
    expect(
      body.parse.links.some(
        (l) => l.url === 'https://github.com/sample-student',
      ),
    ).toBe(true);

    // P1.5: the profile extraction was queued for the new resume.
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).toBe(body.resume.id);

    // P1.6: the evidence fetch was queued for the same resume.
    expect(evidenceQueued).toHaveLength(1);
    expect(evidenceQueued[0]).toBe(body.resume.id);

    // The resumes row exists with the parse result riding along.
    const rows = resumes.rows.get(userId);
    expect(rows).toHaveLength(1);
    expect(rows?.[0].record.title).toBe('sample resume');
    expect(rows?.[0].parseResult.text).toBe(body.parse.text);
  });

  it('is 401 without a session', async () => {
    const { app } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .attach('file', fixture('sample-resume.pdf'));

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Not signed in');
  });

  it('reports an evidence queueing failure honestly, without failing the upload', async () => {
    // The real hook only throws when our own infrastructure does.
    const explodingEvidence = async (): Promise<void> => {
      throw new Error('worker offline');
    };
    const { app, resumes, userId, cookie } = await signedInApp(
      undefined,
      explodingEvidence,
    );

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('sample-resume.pdf'), {
        filename: 'sample resume.pdf',
      });

    // The upload itself succeeded — the failed queueing is reported,
    // never fatal (blueprint: a failed background step is reported).
    expect(res.status).toBe(201);
    expect(res.body.profileStatus).toBe('pending');
    // Every source is honestly failed, so the evidence view can say so.
    const row = (resumes.rows.get(userId) ?? [])[0];
    expect(row.evidenceStatus).toEqual({
      github: { state: 'failed', message: expect.stringContaining('offline') },
      leetcode: {
        state: 'failed',
        message: expect.stringContaining('offline'),
      },
      codeforces: {
        state: 'failed',
        message: expect.stringContaining('offline'),
      },
    });
  });

  it('rejects a scanned PDF with the tips message and stores nothing', async () => {
    const { app, resumes, userId, cookie } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('scanned.pdf'), { filename: 'scan.pdf' });

    expect(res.status).toBe(422);
    const body = UploadErrorResponseSchema.parse(res.body);
    expect(body.code).toBe('scanned_pdf');
    expect(body.message).toMatch(/scanned|image-only/i);
    expect(resumes.rows.get(userId) ?? []).toHaveLength(0);
  });

  it('rejects a long non-resume document', async () => {
    const { app, cookie } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('essay.pdf'), { filename: 'essay.pdf' });

    expect(res.status).toBe(422);
    expect(UploadErrorResponseSchema.parse(res.body).code).toBe('not_a_resume');
  });

  it('rejects bytes that are not a PDF with 415', async () => {
    const { app, cookie } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('definitely not a pdf', 'latin1'), {
        filename: 'note.txt',
      });

    expect(res.status).toBe(415);
    expect(UploadErrorResponseSchema.parse(res.body).code).toBe('not_pdf');
  });

  it('rejects a corrupt PDF structure with 422', async () => {
    const { app, cookie } = await signedInApp();
    const junk = Buffer.concat([
      Buffer.from('%PDF-1.7\n', 'latin1'),
      Buffer.alloc(200, 0x61),
    ]);

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', junk, { filename: 'broken.pdf' });

    expect(res.status).toBe(422);
    expect(UploadErrorResponseSchema.parse(res.body).code).toBe('invalid_pdf');
  });

  it('enforces the 10 MB cap mid-stream', async () => {
    const { app, cookie } = await signedInApp();
    const huge = Buffer.alloc(MAX_UPLOAD_BYTES + 4096, 0x61);
    huge.write('%PDF-1.7\n', 0, 'latin1');

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', huge, { filename: 'huge.pdf' });

    expect(res.status).toBe(413);
    expect(UploadErrorResponseSchema.parse(res.body).code).toBe('too_large');
  });

  it('rejects a non-multipart body', async () => {
    const { app, cookie } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .send('just some text');

    expect(res.status).toBe(400);
    expect(UploadErrorResponseSchema.parse(res.body).code).toBe('no_file');
  });

  it('rejects a second file part', async () => {
    const { app, cookie } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('sample-resume.pdf'), { filename: 'a.pdf' })
      .attach('file2', fixture('sample-resume.pdf'), { filename: 'b.pdf' });

    expect(res.status).toBe(400);
    expect(UploadErrorResponseSchema.parse(res.body).code).toBe('no_file');
    expect(res.body.message).toMatch(/exactly one/i);
  });

  it('reports a queueing failure as profileStatus failed without blocking the upload', async () => {
    const { app, resumes, userId, cookie } = await signedInApp(async () => {
      throw new Error('boss is down');
    });

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('sample-resume.pdf'), { filename: 'q.pdf' });

    // The parse itself succeeded — a background failure is reported,
    // never fatal (blueprint: a failed step never blocks the feature).
    expect(res.status).toBe(201);
    const body = ResumeUploadResponseSchema.parse(res.body);
    expect(body.profileStatus).toBe('failed');
    const row = (resumes.rows.get(userId) ?? [])[0];
    expect(row.profileStatus).toBe('failed');
    expect(row.profileError).toMatch(/queued/iu);
  });
});

describe('GET /api/resumes/:id (the profile read path)', () => {
  async function uploadOne(): Promise<{
    app: ReturnType<typeof createApp>;
    resumes: ReturnType<typeof memoryResumesStore>;
    versions: ReturnType<typeof memoryVersionsStore>;
    userId: string;
    cookie: string;
    otherCookie: string;
    resumeId: string;
  }> {
    const ctx = await signedInApp();
    const res = await request(ctx.app)
      .post('/api/resumes')
      .set('Cookie', ctx.cookie)
      .attach('file', fixture('sample-resume.pdf'), { filename: 'r.pdf' });
    const { resume } = ResumeUploadResponseSchema.parse(res.body);
    return { ...ctx, resumeId: resume.id };
  }

  it('answers 404 for a resume that does not exist or is not owned', async () => {
    const { app, cookie } = await signedInApp();

    const missing = await request(app)
      .get('/api/resumes/0d0e5f8e-6c24-4d34-9e5a-3e5e0a1b2c3d')
      .set('Cookie', cookie);
    expect(missing.status).toBe(404);

    const malformed = await request(app)
      .get('/api/resumes/not-a-uuid')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(404);
  });

  // P1.8 review: a genuine cross-user read — the store owner-filters in
  // SQL, and this pins the behavior the way the evidence routes test does.
  it('answers 404 when another user asks for a real resume', async () => {
    const { app, otherCookie, resumeId } = await uploadOne();

    const notOwned = await request(app)
      .get(`/api/resumes/${resumeId}`)
      .set('Cookie', otherCookie);
    expect(notOwned.status).toBe(404);
  });

  it('is 401 without a session', async () => {
    const { app } = await signedInApp();
    const res = await request(app).get(
      '/api/resumes/0d0e5f8e-6c24-4d34-9e5a-3e5e0a1b2c3d',
    );
    expect(res.status).toBe(401);
  });

  it('reports pending with a null profile before extraction completes', async () => {
    const { app, cookie, resumeId } = await uploadOne();

    const res = await request(app)
      .get(`/api/resumes/${resumeId}`)
      .set('Cookie', cookie);

    expect(res.status).toBe(200);
    const body = ResumeProfileResponseSchema.parse(res.body);
    expect(body.resume.profileStatus).toBe('pending');
    expect(body.versionId).toBeNull();
    expect(body.profile).toBeNull();
  });

  it('returns the full stored profile once the version row exists', async () => {
    const { app, resumes, versions, cookie, resumeId } = await uploadOne();

    // Simulate the completed extraction, as the real worker would leave it.
    const storedProfile: ResumeProfile = {
      sections: [
        {
          kind: 'education',
          title: 'EDUCATION',
          items: [
            {
              id: 'education:1',
              heading: 'B.Tech, Computer Science',
              subheading: 'Sample Institute of Technology',
              dates: '2024-2028',
              bullets: ['Coursework: data structures, operating systems.'],
            },
          ],
        },
      ],
      contact: {
        name: 'Sample Student',
        email: 'sample@example.com',
        phone: null,
        links: [
          {
            label: 'sample@example.com | github.com/sample-student',
            url: 'https://github.com/sample-student',
          },
        ],
      },
      warnings: [],
    };
    await versions.createBaseVersion(resumeId, storedProfile, 'hash');
    await resumes.setProfileStatus(resumeId, 'ready', null);

    const res = await request(app)
      .get(`/api/resumes/${resumeId}`)
      .set('Cookie', cookie);

    expect(res.status).toBe(200);
    const body = ResumeProfileResponseSchema.parse(res.body);
    expect(body.resume.profileStatus).toBe('ready');
    expect(body.versionId).not.toBeNull();
    expect(body.profile?.sections[0].items[0].id).toBe('education:1');
    expect(body.profile?.contact.email).toBe('sample@example.com');
  });

  it('carries the human failure message on a failed extraction', async () => {
    const { app, resumes, cookie, resumeId } = await uploadOne();
    await resumes.setProfileStatus(
      resumeId,
      'failed',
      'AI capacity reached for today — try again tomorrow.',
    );

    const res = await request(app)
      .get(`/api/resumes/${resumeId}`)
      .set('Cookie', cookie);

    const body = ResumeProfileResponseSchema.parse(res.body);
    expect(body.resume.profileStatus).toBe('failed');
    expect(body.resume.profileError).toMatch(/capacity/iu);
    expect(body.profile).toBeNull();
  });
});

describe('titleFromFilename', () => {
  it('strips the extension, path separators and control characters', () => {
    expect(titleFromFilename('resume final v3.pdf')).toBe('resume final v3');
    expect(titleFromFilename('C:\\fake\\path\\CV.pdf')).toBe('CV');
    expect(titleFromFilename('weird\u0000name.pdf')).toBe('weirdname');
    expect(titleFromFilename(undefined)).toBe('Untitled resume');
    expect(titleFromFilename('')).toBe('Untitled resume');
    expect(titleFromFilename('.pdf')).toBe('Untitled resume');
  });
});

describe('looksLikePdf', () => {
  it('finds the magic within the first kilobyte, as real exporters place it', () => {
    expect(looksLikePdf(Buffer.from('%PDF-1.7\nrest', 'latin1'))).toBe(true);
    expect(
      looksLikePdf(
        Buffer.concat([
          Buffer.alloc(64, 0x20),
          Buffer.from('%PDF-1.4', 'latin1'),
        ]),
      ),
    ).toBe(true);
    expect(looksLikePdf(Buffer.from('plain text', 'latin1'))).toBe(false);
    expect(looksLikePdf(Buffer.alloc(0))).toBe(false);
  });
});
