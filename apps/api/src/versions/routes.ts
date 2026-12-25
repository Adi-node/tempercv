import {
  type EditorFinding,
  EditorVersionResponseSchema,
  locateBullet,
  PARSE_BACK_HEADER,
  renderResumeHtml,
  SaveVersionRequestSchema,
  SaveVersionResponseSchema,
  VersionListResponseSchema,
  VersionSummarySchema,
  withItemLinks,
} from '@tempercv/shared';
import express, { type Request, type Response, Router } from 'express';
import { sessionUser } from '../auth/current-user';
import type { AuthStore } from '../auth/store';
import { checkParseBack } from '../export/parse-back';
import { PdfBusyError, type PdfRenderer } from '../export/pdf';
import type { SuggestionsStore } from '../improve/store';
import { profileContentHash } from '../profile/build';
import type { ResumesStore } from '../resumes/store';
import type { RoastRunsStore } from '../roast/runs-store';
import type { StoredVersion, VersionsStore } from './store';

/**
 * P3.1 — the editor's routes, mounted under /api/resumes:
 *
 *   GET  /:id/versions             — the base version and its copies.
 *   POST /:id/versions             — a new full copy of the base version.
 *   GET  /:id/versions/:versionId  — one version plus its roast badges.
 *   PUT  /:id/versions/:versionId  — autosave: { sections, baseHash }.
 *   GET  /:id/versions/:versionId/pdf — P3.7: the saved version as a PDF,
 *                                    with its P3.8 parse-back result in a header.
 *
 * House conventions: owner-checked, our own output validated, failures as
 * one human sentence, never resume content in logs. No LLM call here.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND_MESSAGE = 'Resume version not found';
const INVALID_BODY_MESSAGE = 'Those changes could not be read.';
export const PDF_BUSY_MESSAGE =
  'Many PDFs are being built right now. Try again in a minute.';
export const PDF_FAILED_MESSAGE = 'The PDF could not be built.';
export const SAVE_CONFLICT_MESSAGE =
  'This version was changed somewhere else. Reload it before editing further.';

export interface VersionsMount {
  authStore: AuthStore;
  resumes: ResumesStore;
  versions: VersionsStore;
  runs: RoastRunsStore;
  suggestions: SuggestionsStore;
  renderPdf: PdfRenderer;
}

const summary = (v: StoredVersion) => ({
  id: v.id,
  name: v.name,
  isBase: v.isBase,
});

export function createVersionsRouter({
  authStore,
  resumes,
  versions,
  runs,
  suggestions,
  renderPdf,
}: VersionsMount): Router {
  const router = Router();

  /** Auth + uuid + ownership, then `handle`; every failure is one line. */
  const owned =
    (
      handle: (resumeId: string, req: Request, res: Response) => Promise<void>,
    ) =>
    (req: Request, res: Response): void => {
      void (async () => {
        const user = await sessionUser(authStore, req);
        if (!user) {
          res.status(401).json({ message: 'Not signed in' });
          return;
        }
        const id = String(req.params.id);
        const resume = UUID_RE.test(id)
          ? await resumes.getOwnedResume(id, user.id)
          : null;
        if (!resume) {
          res.status(404).json({ message: NOT_FOUND_MESSAGE });
          return;
        }
        await handle(resume.id, req, res);
      })().catch((err: unknown) => {
        console.error(
          `versions: unexpected failure: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        if (!res.headersSent) {
          res.status(500).json({ message: 'Something went wrong.' });
        }
      });
    };

  const findVersion = async (
    resumeId: string,
    req: Request,
  ): Promise<StoredVersion | null> => {
    const versionId = String(req.params.versionId);
    return UUID_RE.test(versionId)
      ? versions.getVersion(resumeId, versionId)
      : null;
  };

  /** A copy with no roast of its own shows the base version's findings. */
  const badges = async (
    resumeId: string,
    version: StoredVersion,
  ): Promise<EditorFinding[]> => {
    let run = await runs.latestComplete(version.id);
    if (!run && !version.isBase) {
      const base = await versions.getBaseVersion(resumeId);
      run = base ? await runs.latestComplete(base.id) : null;
    }
    return (run?.findings ?? []).map((f) => ({
      id: f.id,
      severity: f.severity,
      quote: f.quote,
      itemRef: f.itemRef,
      reason: f.neutralReason,
    }));
  };

  router.get(
    '/:id/versions',
    owned(async (resumeId, _req, res) => {
      const list = await versions.listVersions(resumeId);
      res.json(
        VersionListResponseSchema.parse({ versions: list.map(summary) }),
      );
    }),
  );

  router.post(
    '/:id/versions',
    owned(async (resumeId, _req, res) => {
      const count = (await versions.listVersions(resumeId)).length;
      const copy = await versions.copyBaseVersion(resumeId, `Copy ${count}`);
      if (!copy) {
        res.status(404).json({ message: NOT_FOUND_MESSAGE });
        return;
      }
      res.status(201).json(VersionSummarySchema.parse(summary(copy)));
    }),
  );

  router.get(
    '/:id/versions/:versionId',
    owned(async (resumeId, req, res) => {
      const version = await findVersion(resumeId, req);
      if (!version) {
        res.status(404).json({ message: NOT_FOUND_MESSAGE });
        return;
      }
      res.json(
        EditorVersionResponseSchema.parse({
          version: { ...summary(version), contentHash: version.contentHash },
          sections: withItemLinks(version.sections, version.contact),
          contact: version.contact,
          findings: await badges(resumeId, version),
        }),
      );
    }),
  );

  // Blueprint: "Preview and PDF use the same HTML and CSS template." No LLM
  // call and no daily limit; nothing is stored on the server.
  router.get(
    '/:id/versions/:versionId/pdf',
    owned(async (resumeId, req, res) => {
      const version = await findVersion(resumeId, req);
      if (!version) {
        res.status(404).json({ message: NOT_FOUND_MESSAGE });
        return;
      }
      const html = renderResumeHtml(version.sections, version.contact);
      let pdf: Uint8Array;
      try {
        pdf = await renderPdf(html);
      } catch (err) {
        if (err instanceof PdfBusyError) {
          res.status(503).json({ message: PDF_BUSY_MESSAGE });
          return;
        }
        // The error's name only: a browser message can quote the page.
        console.error(
          `export: pdf failed: ${err instanceof Error ? err.name : 'unknown'}`,
        );
        res.status(500).json({ message: PDF_FAILED_MESSAGE });
        return;
      }
      // P3.8: "after export, our own parser reads the PDF". It never throws,
      // and a failed check still sends the file.
      const parseBack = await checkParseBack(pdf, html);
      res
        .set(PARSE_BACK_HEADER, encodeURIComponent(JSON.stringify(parseBack)))
        .set('Content-Type', 'application/pdf')
        .set('Content-Disposition', 'attachment; filename="resume.pdf"')
        .set('Cache-Control', 'no-store')
        .send(Buffer.from(pdf));
    }),
  );

  router.put(
    '/:id/versions/:versionId',
    express.json({ limit: '256kb' }),
    owned(async (resumeId, req, res) => {
      const body = SaveVersionRequestSchema.safeParse(req.body);
      if (!body.success) {
        res.status(400).json({ message: INVALID_BODY_MESSAGE });
        return;
      }
      const version = await findVersion(resumeId, req);
      if (!version) {
        res.status(404).json({ message: NOT_FOUND_MESSAGE });
        return;
      }
      const { sections, baseHash } = body.data;
      const newHash = profileContentHash({
        sections,
        contact: version.contact,
        warnings: [],
      });
      const saved = await versions.saveSections(resumeId, version.id, {
        sections,
        baseHash,
        newHash,
      });
      if (!saved) {
        res.status(409).json({ message: SAVE_CONFLICT_MESSAGE });
        return;
      }
      // "If the user edits a bullet while a suggestion is pending, the
      // suggestion is marked stale."
      for (const open of await suggestions.listPending(version.id)) {
        if (!locateBullet(sections, open.targetRef, open.originalText)) {
          await suggestions.close(open.id, 'stale');
        }
      }
      res.json(SaveVersionResponseSchema.parse({ contentHash: newHash }));
    }),
  );

  return router;
}
