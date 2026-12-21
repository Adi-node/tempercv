import { readFileSync } from 'node:fs';
import {
  ResumeUploadResponseSchema,
  UploadErrorResponseSchema,
} from '@tempercv/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { memoryAuthStore } from '../auth/memory-auth-store';
import { hashToken, newToken, SESSION_COOKIE } from '../auth/session';
import { memoryResumesStore } from './memory-resumes-store';
import { looksLikePdf, MAX_UPLOAD_BYTES, titleFromFilename } from './routes';

const FIXTURES = new URL('../../fixtures/', import.meta.url);

function fixture(name: string): Buffer {
  return readFileSync(new URL(name, FIXTURES));
}

async function signedInApp(): Promise<{
  app: ReturnType<typeof createApp>;
  resumes: ReturnType<typeof memoryResumesStore>;
  userId: string;
  cookie: string;
}> {
  const authStore = memoryAuthStore();
  const resumes = memoryResumesStore();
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
  return {
    app,
    resumes,
    userId: user.id,
    cookie: `${SESSION_COOKIE}=${token}`,
  };
}

describe('POST /api/resumes', () => {
  it('parses a real upload, stores the row and returns ordered text, links and warnings', async () => {
    const { app, resumes, userId, cookie } = await signedInApp();

    const res = await request(app)
      .post('/api/resumes')
      .set('Cookie', cookie)
      .attach('file', fixture('sample-resume.pdf'), {
        filename: 'sample resume.pdf',
      });

    expect(res.status).toBe(201);
    const body = ResumeUploadResponseSchema.parse(res.body);
    expect(body.resume.title).toBe('sample resume');
    expect(body.parse.pages[0].lines[0]).toBe('Sample Student');
    expect(body.parse.warnings.map((w) => w.kind)).toContain('scrambled_order');
    expect(
      body.parse.links.some(
        (l) => l.url === 'https://github.com/sample-student',
      ),
    ).toBe(true);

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
