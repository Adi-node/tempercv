import {
  AcceptSuggestionRequestSchema,
  AcceptSuggestionResponseSchema,
  CreateSuggestionRequestSchema,
  DAILY_SUGGESTION_LIMIT,
  fillPlaceholders,
  ImproveSectionRequestSchema,
  locateBullet,
  type ProfileSection,
  type SectionRunEvent,
  SectionRunEventSchema,
  type Suggestion,
  SuggestionStateResponseSchema,
  sectionEstimate,
  sectionTargets,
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
import type { JdStore } from '../roast/jd/store';
import { type UsageStore, utcDay } from '../roast/limits';
import type { RoastRunsStore } from '../roast/runs-store';
import type { StoredVersion, VersionsStore } from '../versions/store';
import {
  ContactInBulletError,
  suggestBullet,
  UnverifiedSuggestionError,
} from './engine';
import { suggestSection } from './section';
import type { SuggestionsStore, SuggestionTrigger } from './store';
import {
  addWorkflowRoutes,
  type Ctx,
  fixFor,
  WORKFLOW_MESSAGES,
} from './workflow-routes';

/**
 * P3.3 — improve one bullet, under /api/resumes/:id/versions/:versionId:
 *
 *   GET  /suggestion                   — open suggestions and today's count.
 *   POST /suggestions                  — { itemId, bullet }: rewrite one bullet.
 *   POST /section-suggestions          — { section, title }: rewrite a section;
 *                                        answers with server-sent events.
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
  oneAtATime: 'Accept or reject the open suggestions first.',
  noSection: 'That section has changed. Wait for it to save, then try again.',
  nothing: 'This section has no bullets the AI can improve.',
  busy: 'A suggestion is already being written for this version.',
  stale: 'That bullet was edited, so the suggestion is out of date.',
  limit: `Daily limit reached: ${DAILY_SUGGESTION_LIMIT} suggestions. It resets at midnight UTC.`,
  contact:
    'This bullet holds contact details, which are never sent to the AI. Remove them to improve it.',
  unverified:
    'The AI kept adding things your resume does not show or banned words, so nothing is suggested.',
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
  /** P3.5 — job descriptions for tailoring, roast runs for fix-a-finding. */
  jds: JdStore;
  runs: RoastRunsStore;
  log?: (line: string) => void;
  now?: () => Date;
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

  /** The open suggestions; those whose bullet is gone are closed as stale. */
  const openSuggestions = async (
    version: StoredVersion,
  ): Promise<Suggestion[]> => {
    const open: Suggestion[] = [];
    for (const s of await suggestions.listPending(version.id)) {
      if (located(version.sections, s)) open.push(s);
      else await suggestions.close(s.id, 'stale');
    }
    return open;
  };

  const state = async (userId: string, open: Suggestion[]) =>
    SuggestionStateResponseSchema.parse({
      suggestions: open,
      used: await usage.suggestionsUsed(userId, today()),
      limit: DAILY_SUGGESTION_LIMIT,
    });

  const sendState = async ({ userId, version, res }: Ctx): Promise<void> => {
    res.json(await state(userId, await openSuggestions(version)));
  };

  /** One call at a time per version. */
  const locked = async (ctx: Ctx, work: () => Promise<void>): Promise<void> => {
    const { id } = ctx.version;
    if (generating.has(id)) return say(ctx.res, 409, IMPROVE_MESSAGES.busy);
    generating.add(id);
    try {
      await work();
    } finally {
      generating.delete(id);
    }
  };

  /** What one bullet's call is given. */
  const inputs = async ({ resumeId, version }: Ctx) => {
    const evidence = await mount.evidence.listForResume(resumeId);
    const parse = await mount.resumes.getParseResult(resumeId);
    return async (itemId: string, bullet: string) => {
      const at = locateBullet(version.sections, itemId, bullet);
      if (!at) throw new Error('bullet not located');
      const section = version.sections[at.section];
      return {
        section,
        item: section.items[at.item],
        bullet,
        name: version.contact.name,
        evidence,
        parse,
        previous: await suggestions.previousTexts(version.id, itemId, bullet),
      };
    };
  };

  /** A failed generation as one sentence and its status. */
  const fail = (res: Response, err: unknown): void => {
    let status = 502;
    let message: string = IMPROVE_MESSAGES.failed;
    if (err instanceof ContactInBulletError) {
      [status, message] = [422, IMPROVE_MESSAGES.contact];
    } else if (err instanceof UnverifiedSuggestionError) {
      [status, message] = [422, IMPROVE_MESSAGES.unverified];
    } else if (err instanceof LlmCapacityError) {
      [status, message] = [503, IMPROVE_MESSAGES.capacity];
    } else {
      log(
        `improve: generation failed: ${
          err instanceof Error ? err.name : typeof err
        }`,
      );
      if (err instanceof LlmNotConfiguredError) status = 503;
    }
    say(res, status, message);
  };

  /** Take a slot, write one suggestion, give the slot back on failure. */
  const generate = async (
    ctx: Ctx,
    itemId: string,
    bullet: string,
    trigger: SuggestionTrigger,
    replaces?: Suggestion,
    fix?: string | null,
  ): Promise<void> => {
    const { userId, version, res } = ctx;
    if (!locateBullet(version.sections, itemId, bullet)) {
      return say(res, 409, IMPROVE_MESSAGES.noBullet);
    }
    const day = today();
    const slot = await usage.consumeSuggestion(
      userId,
      day,
      DAILY_SUGGESTION_LIMIT,
    );
    if (!slot.allowed) return say(res, 429, IMPROVE_MESSAGES.limit);
    let kept = false;
    try {
      const inputFor = await inputs(ctx);
      const out = await suggestBullet(
        { llm, log },
        { ...(await inputFor(itemId, bullet)), fix },
      );
      // "Try another" keeps the old one open until the new one exists.
      if (replaces) await suggestions.close(replaces.id, 'rejected');
      const stored = await suggestions.insert({
        versionId: version.id,
        targetRef: itemId,
        originalText: bullet,
        trigger,
        fixDirection: fix,
        ...out,
      });
      if (!stored) return say(res, 409, IMPROVE_MESSAGES.oneAtATime);
      kept = true;
      await sendState(ctx);
    } catch (err) {
      fail(res, err);
    } finally {
      if (!kept) await usage.refundSuggestion(userId, day);
    }
  };

  const reasonFor = (err: unknown): string => {
    if (err instanceof UnverifiedSuggestionError) {
      return IMPROVE_MESSAGES.unverified;
    }
    if (err instanceof LlmCapacityError) return IMPROVE_MESSAGES.capacity;
    log(
      `improve: generation failed: ${
        err instanceof Error ? err.name : typeof err
      }`,
    );
    return IMPROVE_MESSAGES.failed;
  };

  /**
   * Blueprint: "Improving a whole section counts each bullet suggestion
   * individually." One slot per bullet, given back for each that fails; the
   * consistency pass is not a suggestion and takes none.
   */
  const generateSection = async (ctx: Ctx, index: number): Promise<void> => {
    const { userId, version, res } = ctx;
    const targets = sectionTargets(
      version.sections[index],
      version.contact.name,
    );
    if (targets.length === 0) return say(res, 422, IMPROVE_MESSAGES.nothing);

    const day = today();
    const { run } = sectionEstimate(
      targets.length,
      await usage.suggestionsUsed(userId, day),
      DAILY_SUGGESTION_LIMIT,
    );
    // Slot by slot: another version's run may be spending the same day.
    let slots = 0;
    while (
      slots < run &&
      (await usage.consumeSuggestion(userId, day, DAILY_SUGGESTION_LIMIT))
        .allowed
    ) {
      slots++;
    }
    if (slots === 0) return say(res, 429, IMPROVE_MESSAGES.limit);

    let kept = 0;
    let refunded = false;
    /** Once, before the day's count is reported. */
    const refundUnused = async (): Promise<void> => {
      if (refunded) return;
      refunded = true;
      for (let i = kept; i < slots; i++) {
        await usage.refundSuggestion(userId, day);
      }
    };
    try {
      const inputFor = await inputs(ctx);
      const batch = [];
      for (const t of targets.slice(0, slots)) {
        batch.push(await inputFor(t.itemId, t.bullet));
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      // A closed tab does not stop the run: the list is there on return.
      const send = (event: SectionRunEvent): void => {
        res.write(
          `data: ${JSON.stringify(SectionRunEventSchema.parse(event))}\n\n`,
        );
      };
      try {
        send({ type: 'progress', done: 0, total: slots });
        const results = await suggestSection({ llm, log }, batch, (done) =>
          send({ type: 'progress', done, total: slots }),
        );

        const failures: string[] = [];
        for (const [i, result] of results.entries()) {
          if (!result.ok) {
            failures.push(reasonFor(result.error));
            continue;
          }
          const stored = await suggestions.insert({
            versionId: version.id,
            targetRef: targets[i].itemId,
            originalText: targets[i].bullet,
            trigger: 'improve-section',
            ...result.out,
          });
          if (stored) kept++;
        }
        await refundUnused();
        if (kept === 0) {
          send({
            type: 'error',
            message: failures[0] ?? IMPROVE_MESSAGES.failed,
          });
          return;
        }
        const notes = [];
        if (failures.length > 0) {
          const reasons = [...new Set(failures)].join(' ');
          notes.push(
            `${failures.length} of ${slots} bullets got no suggestion and did not count. ${reasons}`,
          );
        }
        if (targets.length > slots) {
          notes.push(
            `${targets.length - slots} more bullets were left for tomorrow's limit.`,
          );
        }
        // Edited while the run was going: those are stale already.
        const latest = await versions.getVersion(ctx.resumeId, version.id);
        send({
          type: 'done',
          state: await state(userId, await openSuggestions(latest ?? version)),
          note: notes.join(' ') || null,
        });
      } catch (err) {
        send({ type: 'error', message: reasonFor(err) });
      } finally {
        res.end();
      }
    } finally {
      await refundUnused();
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
      await sendState(ctx);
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
      await locked(ctx, async () => {
        const open = await openSuggestions(ctx.version);
        if (open.length > 0) {
          // Already written for this bullet: showing it again costs nothing.
          const same = open.some(
            (s) =>
              s.targetRef === body.data.itemId && s.originalText === bullet,
          );
          if (same) return sendState(ctx);
          return say(ctx.res, 409, IMPROVE_MESSAGES.oneAtATime);
        }
        const { itemId, findingId } = body.data;
        let fix: string | null = null;
        if (findingId) {
          const at = locateBullet(ctx.version.sections, itemId, bullet);
          if (at) {
            fix = await fixFor(mount, ctx, findingId, {
              section: ctx.version.sections[at.section],
              itemId,
              bullet,
            });
          }
          if (!fix) {
            return say(ctx.res, 409, WORKFLOW_MESSAGES.noFinding);
          }
        }
        await generate(
          ctx,
          itemId,
          bullet,
          fix ? 'fix-finding' : 'improve-bullet',
          undefined,
          fix,
        );
      });
    }),
  );

  router.post(
    `${BASE}/section-suggestions`,
    express.json({ limit: '16kb' }),
    owned(async (ctx) => {
      const body = ImproveSectionRequestSchema.safeParse(ctx.req.body);
      if (!body.success) return say(ctx.res, 400, IMPROVE_MESSAGES.badBody);
      const section = ctx.version.sections[body.data.section];
      if (section?.title !== body.data.title) {
        return say(ctx.res, 409, IMPROVE_MESSAGES.noSection);
      }
      await locked(ctx, async () => {
        if ((await openSuggestions(ctx.version)).length > 0) {
          return say(ctx.res, 409, IMPROVE_MESSAGES.oneAtATime);
        }
        await generateSection(ctx, body.data.section);
      });
    }),
  );

  router.post(
    `${BASE}/suggestions/:sid/another`,
    owned(async (ctx) => {
      await locked(ctx, async () => {
        const open = await target(ctx);
        if (!open) return;
        await generate(
          ctx,
          open.targetRef,
          open.originalText,
          'try-another',
          open,
          await suggestions.fixDirectionOf(open.id),
        );
      });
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
        await sendState(ctx);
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

  addWorkflowRoutes(router, {
    mount,
    engine: { llm, log },
    owned,
    locked,
    fail,
    say,
    badBody: IMPROVE_MESSAGES.badBody,
    limitMessage: IMPROVE_MESSAGES.limit,
  });

  return router;
}
