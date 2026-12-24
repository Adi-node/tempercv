import {
  AcceptSuggestionRequestSchema,
  AcceptSuggestionResponseSchema,
  CreateSuggestionRequestSchema,
  DAILY_SUGGESTION_LIMIT,
  fillPlaceholders,
  locateBullet,
  type ProfileSection,
  type Suggestion,
  SuggestionStateResponseSchema,
} from '@tempercv/shared';
import express, { type Request, type Response, Router } from 'express';
import { sessionUser } from '../auth/current-user';
import type { AuthStore } from '../auth/store';
import type { EvidenceStore } from '../evidence/store';
import type { LlmClient } from '../llm/client';
import { LlmCapacityError, LlmNotConfiguredError } from '../llm/errors';
import { withTransientRetry } from '../llm/retry';
import { profileContentHash } from '../profile/build';
import type { ResumesStore } from '../resumes/store';
import { type UsageStore, utcDay } from '../roast/limits';
import type { StoredVersion, VersionsStore } from '../versions/store';
import {
  ContactInBulletError,
  suggestBullet,
  UnverifiedSuggestionError,
} from './engine';
import type { SuggestionsStore, SuggestionTrigger } from './store';

/**
 * P3.3 — improve one bullet, under /api/resumes/:id/versions/:versionId:
 *
 *   GET  /suggestion                   — the open suggestion and today's count.
 *   POST /suggestions                  — { itemId, bullet }: rewrite one bullet.
 *   POST /suggestions/:sid/another     — "Try another".
 *   POST /suggestions/:sid/reject
 *   POST /suggestions/:sid/stale       — the bullet was edited under it.
 *   POST /suggestions/:sid/accept      — { answers }: the final bullet text.
 *
 * Accept returns the text and the editor applies it, so undo and autosave
 * keep one owner of the sections. Never logs resume or answer text.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const IMPROVE_MESSAGES = {
  notFound: 'Resume version not found',
  noSuggestion: 'That suggestion is no longer open.',
  badBody: 'That request could not be read.',
  noBullet: 'That bullet has changed. Wait for it to save, then try again.',
  oneAtATime: 'Accept or reject the open suggestion first.',
  busy: 'A suggestion is already being written for this version.',
  stale: 'That bullet was edited, so the suggestion is out of date.',
  limit: `Daily limit reached: ${DAILY_SUGGESTION_LIMIT} suggestions. It resets at midnight UTC.`,
  contact:
    'This bullet holds contact details, which are never sent to the AI. Remove them to improve it.',
  unverified:
    'The AI kept adding things your resume does not show, so nothing is suggested.',
  capacity: 'AI capacity reached for today.',
  failed: 'The AI could not be reached. Try again in a minute.',
} as const;

export interface ImproveMount {
  authStore: AuthStore;
  resumes: ResumesStore;
  versions: VersionsStore;
  evidence: EvidenceStore;
  suggestions: SuggestionsStore;
  usage: UsageStore;
  llm: LlmClient;
  log?: (line: string) => void;
  now?: () => Date;
}

interface Ctx {
  userId: string;
  resumeId: string;
  version: StoredVersion;
  req: Request;
  res: Response;
}

export function createImproveRouter(mount: ImproveMount): Router {
  const router = Router();
  const { suggestions, usage, versions } = mount;
  const log = mount.log ?? (() => {});
  const today = () => utcDay(mount.now?.() ?? new Date());
  const llm = withTransientRetry(mount.llm);
  /** Versions with a call in flight: a double click must not spend twice. */
  const generating = new Set<string>();

  const say = (res: Response, status: number, message: string): void => {
    res.status(status).json({ message });
  };

  const owned =
    (handle: (ctx: Ctx) => Promise<void>) =>
    (req: Request, res: Response): void => {
      void (async () => {
        const user = await sessionUser(mount.authStore, req);
        if (!user) return say(res, 401, 'Not signed in');
        const id = String(req.params.id);
        const versionId = String(req.params.versionId);
        const resume = UUID_RE.test(id)
          ? await mount.resumes.getOwnedResume(id, user.id)
          : null;
        const version =
          resume && UUID_RE.test(versionId)
            ? await versions.getVersion(resume.id, versionId)
            : null;
        if (!resume || !version) {
          return say(res, 404, IMPROVE_MESSAGES.notFound);
        }
        await handle({
          userId: user.id,
          resumeId: resume.id,
          version,
          req,
          res,
        });
      })().catch((err: unknown) => {
        // The class name only: a message can quote resume text.
        log(
          `improve: unexpected failure: ${
            err instanceof Error ? err.name : typeof err
          }`,
        );
        if (!res.headersSent) say(res, 500, 'Something went wrong.');
      });
    };

  const located = (sections: ProfileSection[], s: Suggestion) =>
    locateBullet(sections, s.targetRef, s.originalText);

  /** The open suggestion, closed as stale first if its bullet is gone. */
  const openSuggestion = async (
    version: StoredVersion,
  ): Promise<Suggestion | null> => {
    const open = await suggestions.getPending(version.id);
    if (open && !located(version.sections, open)) {
      await suggestions.close(open.id, 'stale');
      return null;
    }
    return open;
  };

  const sendState = async (
    { userId, res }: Ctx,
    suggestion: Suggestion | null,
  ): Promise<void> => {
    res.json(
      SuggestionStateResponseSchema.parse({
        suggestion,
        used: await usage.suggestionsUsed(userId, today()),
        limit: DAILY_SUGGESTION_LIMIT,
      }),
    );
  };

  /** Take a slot, write one suggestion, give the slot back on failure. */
  const generate = async (
    ctx: Ctx,
    itemId: string,
    bullet: string,
    trigger: SuggestionTrigger,
    replaces?: Suggestion,
  ): Promise<void> => {
    const { userId, resumeId, version, res } = ctx;
    const position = locateBullet(version.sections, itemId, bullet);
    if (!position) return say(res, 409, IMPROVE_MESSAGES.noBullet);
    if (generating.has(version.id)) {
      return say(res, 409, IMPROVE_MESSAGES.busy);
    }
    generating.add(version.id);
    const day = today();
    try {
      const slot = await usage.consumeSuggestion(
        userId,
        day,
        DAILY_SUGGESTION_LIMIT,
      );
      if (!slot.allowed) return say(res, 429, IMPROVE_MESSAGES.limit);
      let kept = false;
      try {
        const section = version.sections[position.section];
        const out = await suggestBullet(
          { llm, log },
          {
            section,
            item: section.items[position.item],
            bullet,
            name: version.contact.name,
            evidence: await mount.evidence.listForResume(resumeId),
            parse: await mount.resumes.getParseResult(resumeId),
            previous: await suggestions.previousTexts(
              version.id,
              itemId,
              bullet,
            ),
          },
        );
        // "Try another" keeps the old one open until the new one exists.
        if (replaces) await suggestions.close(replaces.id, 'rejected');
        const stored = await suggestions.insert({
          versionId: version.id,
          targetRef: itemId,
          originalText: bullet,
          trigger,
          ...out,
        });
        if (!stored) return say(res, 409, IMPROVE_MESSAGES.oneAtATime);
        kept = true;
        await sendState(ctx, stored);
      } catch (err) {
        if (err instanceof ContactInBulletError) {
          return say(res, 422, IMPROVE_MESSAGES.contact);
        }
        if (err instanceof UnverifiedSuggestionError) {
          return say(res, 422, IMPROVE_MESSAGES.unverified);
        }
        if (err instanceof LlmCapacityError) {
          return say(res, 503, IMPROVE_MESSAGES.capacity);
        }
        log(
          `improve: generation failed: ${
            err instanceof Error ? err.name : typeof err
          }`,
        );
        return say(
          res,
          err instanceof LlmNotConfiguredError ? 503 : 502,
          IMPROVE_MESSAGES.failed,
        );
      } finally {
        if (!kept) await usage.refundSuggestion(userId, day);
      }
    } finally {
      generating.delete(version.id);
    }
  };

  /** The open suggestion named in the URL, or a 409. */
  const target = async (ctx: Ctx): Promise<Suggestion | null> => {
    const sid = String(ctx.req.params.sid);
    const found = UUID_RE.test(sid)
      ? await suggestions.get(ctx.version.id, sid)
      : null;
    if (found?.status !== 'pending') {
      say(ctx.res, 409, IMPROVE_MESSAGES.noSuggestion);
      return null;
    }
    return found;
  };

  const BASE = '/:id/versions/:versionId';

  router.get(
    `${BASE}/suggestion`,
    owned(async (ctx) => {
      await sendState(ctx, await openSuggestion(ctx.version));
    }),
  );

  router.post(
    `${BASE}/suggestions`,
    express.json({ limit: '16kb' }),
    owned(async (ctx) => {
      const body = CreateSuggestionRequestSchema.safeParse(ctx.req.body);
      if (!body.success) return say(ctx.res, 400, IMPROVE_MESSAGES.badBody);
      // The stored bullet, not the trimmed request text, is the target.
      const raw: unknown = ctx.req.body.bullet;
      const bullet = typeof raw === 'string' ? raw : body.data.bullet;
      const open = await openSuggestion(ctx.version);
      if (open) {
        // Already written for this bullet: showing it again costs nothing.
        if (
          open.targetRef === body.data.itemId &&
          open.originalText === bullet
        ) {
          return sendState(ctx, open);
        }
        return say(ctx.res, 409, IMPROVE_MESSAGES.oneAtATime);
      }
      await generate(ctx, body.data.itemId, bullet, 'improve-bullet');
    }),
  );

  router.post(
    `${BASE}/suggestions/:sid/another`,
    owned(async (ctx) => {
      const open = await target(ctx);
      if (!open) return;
      await generate(
        ctx,
        open.targetRef,
        open.originalText,
        'try-another',
        open,
      );
    }),
  );

  for (const [action, status] of [
    ['reject', 'rejected'],
    ['stale', 'stale'],
  ] as const) {
    router.post(
      `${BASE}/suggestions/:sid/${action}`,
      owned(async (ctx) => {
        const open = await target(ctx);
        if (!open) return;
        await suggestions.close(open.id, status);
        await sendState(ctx, null);
      }),
    );
  }

  router.post(
    `${BASE}/suggestions/:sid/accept`,
    express.json({ limit: '16kb' }),
    owned(async (ctx) => {
      const body = AcceptSuggestionRequestSchema.safeParse(ctx.req.body);
      if (!body.success) return say(ctx.res, 400, IMPROVE_MESSAGES.badBody);
      const open = await target(ctx);
      if (!open) return;
      if (!located(ctx.version.sections, open)) {
        await suggestions.close(open.id, 'stale');
        return say(ctx.res, 409, IMPROVE_MESSAGES.stale);
      }
      // Only the placeholders that were asked about can be filled.
      const answers: Record<string, string> = {};
      for (const { placeholder } of open.questions) {
        const answer = body.data.answers[placeholder]
          ?.replace(/\s+/g, ' ')
          .trim();
        if (answer) answers[placeholder] = answer;
      }
      const text = fillPlaceholders(open.suggestedText, answers);
      if (!(await suggestions.close(open.id, 'accepted'))) {
        return say(ctx.res, 409, IMPROVE_MESSAGES.noSuggestion);
      }
      // "The user's answer is written straight into the bullet and the
      // profile": on a copy, the base version (the profile) gets it too.
      if (!ctx.version.isBase && Object.keys(answers).length > 0) {
        await writeToProfile(ctx.resumeId, open, text);
      }
      ctx.res.json(AcceptSuggestionResponseSchema.parse({ text }));
    }),
  );

  /** Replace the same untouched bullet in the base version, if it is there. */
  const writeToProfile = async (
    resumeId: string,
    suggestion: Suggestion,
    text: string,
  ): Promise<void> => {
    const base = await versions.getBaseVersion(resumeId);
    const at = base && located(base.sections, suggestion);
    if (!base || !at) return;
    const sections = structuredClone(base.sections);
    sections[at.section].items[at.item].bullets[at.bullet] = text;
    await versions.saveSections(resumeId, base.id, {
      sections,
      baseHash: base.contentHash,
      newHash: profileContentHash({
        sections,
        contact: base.contact,
        warnings: [],
      }),
    });
  };

  return router;
}
