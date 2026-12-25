import {
  bulletForFinding,
  DAILY_SUGGESTION_LIMIT,
  HeadlineRequestSchema,
  HeadlineResponseSchema,
  maskContactDetails,
  type ProfileSection,
  SkillsCleanupResponseSchema,
  TailorRequestSchema,
  TailorResponseSchema,
} from '@tempercv/shared';
import express, { type Request, type Response, type Router } from 'express';
import { profileContentHash } from '../profile/build';
import { loadJd } from '../roast/jd/cache';
import { utcDay } from '../roast/limits';
import type { StoredVersion } from '../versions/store';
import type { EngineDeps } from './engine';
import { writeHeadline } from './headline';
import type { ImproveMount } from './routes';
import { cleanupSkills } from './skills';
import { tailorSections } from './tailor';
import { codeExplanation, explainTailoring } from './tailor-explain';

/**
 * P3.5 — the other workflows, under /api/resumes/:id/versions/:versionId:
 *
 *   GET  /skills-cleanup — code only: the cleaned skills sections.
 *   POST /headline       — { kind, previous }: a headline or summary.
 *   POST /tailor         — { jdText }: a reordered copy for one job.
 *
 * "Fix a finding" is the bullet workflow itself (routes.ts) and uses
 * `fixFor` below. Skills and headline return text the editor applies, so
 * undo and autosave keep one owner of the sections.
 */

export const WORKFLOW_MESSAGES = {
  noKeywords:
    'No technology the app knows was found in that job description, so there is nothing to tailor by.',
  noFinding: 'That finding no longer points at this bullet.',
  nothingToRead: 'There is nothing on the resume to summarize yet.',
} as const;

export interface Ctx {
  userId: string;
  resumeId: string;
  version: StoredVersion;
  req: Request;
  res: Response;
}

/** The pieces of the suggestion router these routes share. */
export interface WorkflowHost {
  mount: ImproveMount;
  engine: EngineDeps;
  owned: (
    handle: (ctx: Ctx) => Promise<void>,
  ) => (req: Request, res: Response) => void;
  locked: (ctx: Ctx, work: () => Promise<void>) => Promise<void>;
  /** Answer a failed generation with its sentence and status. */
  fail: (res: Response, err: unknown) => void;
  say: (res: Response, status: number, message: string) => void;
  badBody: string;
  limitMessage: string;
}

/**
 * The fix direction of a roast finding, if it points at this bullet. A copy
 * with no roast of its own reads the base version's, like the badges.
 */
export async function fixFor(
  mount: ImproveMount,
  ctx: Ctx,
  findingId: string,
  target: { section: ProfileSection; itemId: string; bullet: string },
): Promise<string | null> {
  const { runs, versions } = mount;
  let run = await runs.latestComplete(ctx.version.id);
  if (!run && !ctx.version.isBase) {
    const base = await versions.getBaseVersion(ctx.resumeId);
    run = base ? await runs.latestComplete(base.id) : null;
  }
  const finding = run?.findings.find((f) => f.id === findingId);
  if (!finding) return null;
  const item = target.section.items.find((i) => i.id === target.itemId);
  if (!item) return null;
  const only = {
    ...target.section,
    items: [{ ...item, bullets: [target.bullet] }],
  };
  return bulletForFinding([only], finding) ? finding.fixDirection : null;
}

export function addWorkflowRoutes(router: Router, host: WorkflowHost): void {
  const { mount, engine, owned, locked, fail, say } = host;
  const { usage, versions } = mount;
  const log = mount.log ?? (() => {});
  const today = () => utcDay(mount.now?.() ?? new Date());
  const BASE = '/:id/versions/:versionId';
  const json = express.json({ limit: '32kb' });

  router.get(
    `${BASE}/skills-cleanup`,
    owned(async ({ resumeId, version, res }) => {
      const evidence = await mount.evidence.listForResume(resumeId);
      res.json(
        SkillsCleanupResponseSchema.parse({
          sections: cleanupSkills(version.sections, evidence),
        }),
      );
    }),
  );

  router.post(
    `${BASE}/headline`,
    json,
    owned(async (ctx) => {
      const body = HeadlineRequestSchema.safeParse(ctx.req.body);
      if (!body.success) return say(ctx.res, 400, host.badBody);
      const { userId, version, res } = ctx;
      if (version.sections.every((s) => s.items.length === 0)) {
        return say(res, 422, WORKFLOW_MESSAGES.nothingToRead);
      }
      await locked(ctx, async () => {
        const day = today();
        const slot = await usage.consumeSuggestion(
          userId,
          day,
          DAILY_SUGGESTION_LIMIT,
        );
        if (!slot.allowed) return say(res, 429, host.limitMessage);
        let kept = false;
        try {
          const out = await writeHeadline(engine, {
            ...body.data,
            sections: version.sections,
            name: version.contact.name,
          });
          kept = true;
          res.json(
            HeadlineResponseSchema.parse({
              ...out,
              used: await usage.suggestionsUsed(userId, day),
              limit: DAILY_SUGGESTION_LIMIT,
            }),
          );
        } catch (err) {
          fail(res, err);
        } finally {
          if (!kept) await usage.refundSuggestion(userId, day);
        }
      });
    }),
  );

  /**
   * The one LLM call of a tailoring. It takes a suggestion slot; with none
   * left, or on failure, the code's own sentence stands.
   */
  const explain = async (
    userId: string,
    matched: string[],
    moves: string[],
  ): Promise<string> => {
    const fallback = codeExplanation(matched, moves);
    if (moves.length === 0) return fallback;
    const day = today();
    const slot = await usage.consumeSuggestion(
      userId,
      day,
      DAILY_SUGGESTION_LIMIT,
    );
    if (!slot.allowed) return fallback;
    try {
      return await explainTailoring(engine, { matched, moves });
    } catch (err) {
      await usage.refundSuggestion(userId, day);
      // The class name only: a message can quote resume text.
      log(
        `improve: explanation failed: ${
          err instanceof Error ? err.name : typeof err
        }`,
      );
      return fallback;
    }
  };

  router.post(
    `${BASE}/tailor`,
    json,
    owned(async (ctx) => {
      const body = TailorRequestSchema.safeParse(ctx.req.body);
      if (!body.success) return say(ctx.res, 400, host.badBody);
      const { userId, resumeId, version, res } = ctx;
      await locked(ctx, async () => {
        const jd = await loadJd(mount.jds, userId, body.data.jdText);
        const { required, preferred } = jd.keywords;
        if (required.length + preferred.length === 0) {
          return say(res, 422, WORKFLOW_MESSAGES.noKeywords);
        }
        const out = tailorSections(version.sections, jd.keywords);
        const contentHash = profileContentHash({
          sections: out.sections,
          contact: version.contact,
          warnings: [],
        });
        const all = await versions.listVersions(resumeId);
        // The same job on the same text: that copy exists, and costs nothing.
        const existing = all.find(
          (v) => v.jdId === jd.id && v.contentHash === contentHash,
        );
        const copy =
          existing ??
          (await versions.createTailoredVersion(resumeId, version.id, {
            name: `Tailored ${all.filter((v) => v.jdId !== null).length + 1}`,
            jdId: jd.id,
            sections: out.sections,
            contentHash,
          }));
        if (!copy) return say(res, 500, 'Something went wrong.');
        const name = version.contact.name;
        const masked = (text: string) => maskContactDetails(text, name).text;
        const explanation = existing
          ? codeExplanation(out.matched, out.moves)
          : await explain(userId, out.matched, out.moves.map(masked));
        res.json(
          TailorResponseSchema.parse({
            version: { id: copy.id, name: copy.name, isBase: copy.isBase },
            explanation,
            moves: out.moves,
            matched: out.matched,
            missing: out.missing,
          }),
        );
      });
    }),
  );
}
