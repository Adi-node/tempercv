import { basename } from 'node:path';
import {
  type ParsedResume,
  ResumeProfileResponseSchema,
  ResumeUploadResponseSchema,
  UploadErrorResponseSchema,
} from '@tempercv/shared';
import Busboy from 'busboy';
import { type Request, type Response, Router } from 'express';
import { sessionUser } from '../auth/current-user';
import type { AuthStore } from '../auth/store';
import { EVIDENCE_QUEUEING_FAILED_MESSAGE } from '../evidence/messages';
import { ParseUploadError, parseResumePdf } from '../parse/parse-resume';
import type { VersionsStore } from '../versions/store';
import type { ResumesStore } from './store';

/**
 * P1.4 — POST /api/resumes: the upload endpoint. Streams the multipart body
 * with busboy into a capped in-memory buffer (the adopted open default:
 * busboy streaming, 10 MB cap), parses it, stores the resumes row with the
 * parse result, and answers with ordered text, links and warnings.
 *
 * Blueprint privacy rule: "The uploaded PDF is deleted right after
 * parsing." The PDF bytes are NEVER written to disk at all — they live in
 * one memory buffer that is zeroed the moment parsing finishes (pdfjs
 * detaches its own copy, verified in docs/notes/pdfjs-dist.md), so nothing
 * of the file survives the request.
 */

/** The adopted upload cap (open default recorded in plan.md). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface ResumesMount {
  store: ResumesStore;
  /** Upload is protected: a resume belongs to a user. */
  authStore: AuthStore;
  /**
   * P1.5 — called with the new resume's id once the row is stored: the
   * real implementation queues the LLM profile extraction on pg-boss.
   * Its failure must never block the upload (blueprint: a failed
   * background step is reported, not fatal) — the route marks the resume
   * failed and answers 201 with profileStatus 'failed'.
   */
  onUploaded?: (resumeId: string) => Promise<void>;
  /**
   * P1.6 — queue the evidence fetch (detect links, write the initial
   * status map, send one job per source). Same never-fatal contract as
   * onUploaded: a systemic failure marks every source failed and the
   * upload still answers 201.
   */
  onEvidence?: (resumeId: string) => Promise<void>;
  /** The profile read path (GET /:id) composes the stored version. */
  versions: VersionsStore;
}

const NO_FILE_MESSAGE =
  'Send the resume as multipart/form-data with one PDF file.';
const TOO_MANY_FILES_MESSAGE = 'Send exactly one PDF file.';
const UNREADABLE_UPLOAD_MESSAGE = 'The upload could not be read.';
const TOO_LARGE_MESSAGE =
  'The PDF is larger than the 10 MB cap. Export a lighter file and try again.';
const NOT_PDF_MESSAGE =
  'The uploaded file is not a PDF. Export or download your resume as a PDF and upload that.';
const UNEXPECTED_MESSAGE = 'Upload failed unexpectedly. Please try again.';
const QUEUEING_FAILED_MESSAGE =
  'The profile could not be queued — the AI worker is offline. Please try again later.';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** File name from the multipart part -> display title for the resumes row. */
export function titleFromFilename(filename: string | undefined): string {
  const base = filename ? basename(filename.replace(/\\/g, '/')) : '';
  const stripped = base
    .replace(/\.pdf$/i, '')
    // \p{Cc} = all control characters, DEL included.
    .replace(/[\p{Cc}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, 120) || 'Untitled resume';
}

interface CollectedUpload {
  bytes: Buffer;
  filename: string | undefined;
}

/**
 * Stream the single expected file part into memory, enforcing the cap
 * mid-stream. Rejects with ParseUploadError (its code enum covers the
 * collect-stage failures too).
 */
function collectPdf(req: Request): Promise<CollectedUpload> {
  return new Promise((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 0 },
    });

    const chunks: Buffer[] = [];
    let filename: string | undefined;
    let total = 0;
    let fileStarted = false;
    let fileEnded = false;
    let truncated = false;
    let settled = false;

    const settle = (err: ParseUploadError | null, out?: CollectedUpload) => {
      if (settled) {
        return;
      }
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve(out as CollectedUpload);
      }
    };

    bb.on('file', (_name, file, info) => {
      fileStarted = true;
      filename = info.filename;
      file.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_UPLOAD_BYTES) {
          truncated = true;
        }
        chunks.push(chunk);
      });
      file.on('limit', () => {
        truncated = true;
      });
      file.on('end', () => {
        fileEnded = true;
      });
      // Drain so 'close' always fires even if we lost interest.
      file.resume();
    });

    bb.on('filesLimit', () => {
      settle(new ParseUploadError('no_file', TOO_MANY_FILES_MESSAGE, 400));
    });

    bb.on('error', () => {
      settle(new ParseUploadError('no_file', UNREADABLE_UPLOAD_MESSAGE, 400));
    });

    bb.on('close', () => {
      // No further data can arrive — scrub the chunk holders in every
      // exit path, settled or not (defense in depth for the privacy rule).
      const scrub = (): void => {
        for (const chunk of chunks) {
          chunk.fill(0);
        }
        chunks.length = 0;
      };

      if (settled) {
        scrub();
        return;
      }
      if (!fileStarted || !fileEnded) {
        // Socket closed mid-part: nothing usable arrived.
        scrub();
        settle(new ParseUploadError('no_file', NO_FILE_MESSAGE, 400));
        return;
      }
      if (truncated) {
        scrub();
        settle(new ParseUploadError('too_large', TOO_LARGE_MESSAGE, 413));
        return;
      }
      const bytes = Buffer.concat(chunks);
      scrub();
      settle(null, { bytes, filename });
    });

    // A request stream that dies mid-upload must not hang the promise.
    // After a normal end (readableEnded) busboy's own 'close' settles —
    // with small one-chunk bodies req 'close' fires before the file part
    // has flushed, so only a destroyed stream reaches the settle here.
    req.on('close', () => {
      if (!settled && !fileEnded && !req.readableEnded) {
        settle(new ParseUploadError('no_file', NO_FILE_MESSAGE, 400));
      }
    });

    req.pipe(bb);
  });
}

/** True when the bytes start like a PDF (the magic may sit within 1 KB). */
export function looksLikePdf(bytes: Buffer): boolean {
  return bytes.subarray(0, 1024).includes('%PDF-');
}

export function createResumesRouter({
  store,
  authStore,
  onUploaded,
  onEvidence,
  versions,
}: ResumesMount): Router {
  const router = Router();

  const fail = (res: Response, status: number, body: unknown): void => {
    if (res.writableEnded) {
      return;
    }
    res.status(status).json(body);
  };

  router.post('/', (req: Request, res: Response) => {
    void (async () => {
      // Auth first — never consume the body for a request that cannot run.
      const user = await sessionUser(authStore, req);
      if (!user) {
        fail(res, 401, { message: 'Not signed in' });
        return;
      }

      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.startsWith('multipart/form-data')) {
        fail(
          res,
          400,
          UploadErrorResponseSchema.parse({
            code: 'no_file',
            message: NO_FILE_MESSAGE,
          }),
        );
        return;
      }

      const collected = await collectPdf(req);

      // Reject non-PDFs before handing anything to the parser.
      if (!looksLikePdf(collected.bytes)) {
        collected.bytes.fill(0);
        fail(
          res,
          415,
          UploadErrorResponseSchema.parse({
            code: 'not_pdf',
            message: NOT_PDF_MESSAGE,
          }),
        );
        return;
      }

      // The one place the upload bytes exist as a whole. Parse, then zero
      // them in the finally — the blueprint's delete-after-parsing.
      let parsed: ParsedResume;
      try {
        parsed = await parseResumePdf(collected.bytes);
      } finally {
        collected.bytes.fill(0);
      }

      const title = titleFromFilename(collected.filename);
      const record = await store.createResume(user.id, title, parsed);

      // P1.5: queue the LLM profile extraction. The upload itself has
      // succeeded — a queueing failure is reported, never fatal.
      let profileStatus: 'pending' | 'failed' = 'pending';
      if (onUploaded) {
        try {
          await onUploaded(record.id);
        } catch (err) {
          profileStatus = 'failed';
          await store.setProfileStatus(
            record.id,
            'failed',
            QUEUEING_FAILED_MESSAGE,
          );
          console.error(
            `upload: could not queue profile extraction: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // P1.6: queue the evidence fetch — same contract: reported, never
      // fatal. A systemic failure marks every source failed so the
      // evidence view honestly says "could not be checked".
      if (onEvidence) {
        try {
          await onEvidence(record.id);
        } catch (err) {
          const failedStatus = {
            state: 'failed' as const,
            message: EVIDENCE_QUEUEING_FAILED_MESSAGE,
          };
          await store.setEvidenceStatus(record.id, {
            github: failedStatus,
            leetcode: failedStatus,
            codeforces: failedStatus,
          });
          console.error(
            `upload: could not queue evidence fetch: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      res.status(201).json(
        ResumeUploadResponseSchema.parse({
          resume: record,
          parse: parsed,
          profileStatus,
        }),
      );
    })().catch((err: unknown) => {
      if (err instanceof ParseUploadError) {
        fail(
          res,
          err.httpStatus,
          UploadErrorResponseSchema.parse({
            code: err.code,
            message: err.message,
          }),
        );
        return;
      }
      // Status and message only — never the bytes, never a stack trace.
      console.error(
        `upload: unexpected failure: ${err instanceof Error ? err.message : String(err)}`,
      );
      fail(res, 500, { message: UNEXPECTED_MESSAGE });
    });
  });

  /**
   * P1.5 — the profile read path the UI (P1.7) polls: status now, the
   * full profile once extraction completes. Owner-only, and the response
   * is validated against our own schema before it leaves (house rule).
   */
  router.get('/:id', (req: Request, res: Response) => {
    void (async () => {
      const user = await sessionUser(authStore, req);
      if (!user) {
        fail(res, 401, { message: 'Not signed in' });
        return;
      }
      // A malformed id can never match a uuid column — answer 404 before
      // it would make Postgres throw on the comparison.
      const idParam = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;
      if (!idParam || !UUID_RE.test(idParam)) {
        fail(res, 404, { message: 'Resume not found' });
        return;
      }
      const resume = await store.getOwnedResume(idParam, user.id);
      if (!resume) {
        fail(res, 404, { message: 'Resume not found' });
        return;
      }

      const version =
        resume.profileStatus === 'ready'
          ? await versions.getBaseVersion(resume.id)
          : null;
      // A version whose sections were all deleted is still a profile.
      const parse = version ? await store.getParseResult(resume.id) : null;

      // Compose the stored shape back into the full profile (sections +
      // contact from the version row, warnings from the parse).
      const profile =
        version && parse
          ? {
              sections: version.sections,
              contact: version.contact,
              warnings: parse.warnings,
            }
          : null;

      res.status(200).json(
        ResumeProfileResponseSchema.parse({
          resume: {
            id: resume.id,
            title: resume.title,
            profileStatus: resume.profileStatus,
            profileError: resume.profileError,
          },
          versionId: version?.id ?? null,
          profile,
        }),
      );
    })().catch((err: unknown) => {
      console.error(
        `resume read: unexpected failure: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      fail(res, 500, { message: UNEXPECTED_MESSAGE });
    });
  });

  return router;
}
