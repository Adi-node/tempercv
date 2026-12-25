import type {
  Contact,
  FindingCategory,
  JdKeywords,
  ParsedResume,
  ProfileSection,
  ResumeProfile,
  RewriteTone,
} from '@tempercv/shared';
import {
  maskSections,
  renderResumeHtml,
  roastSections,
} from '@tempercv/shared';
import type { EvidenceStore } from '../evidence/store';
import type { LlmClient } from '../llm/client';
import { roastAnalysisPromptVersion } from '../llm/prompts';
import { withTransientRetry } from '../llm/retry';
import { parseResumePdf } from '../parse/parse-resume';
import type { ResumesStore } from '../resumes/store';
import type { VersionsStore } from '../versions/store';
import { analyzeAllSections, renderSectionText } from './analyze';
import { checkEvidence } from './checks/evidence';
import { checkStructure } from './checks/structure';
import { checkText } from './checks/text';
import { computeRoastInputHash } from './hash';
import { loadJd } from './jd/cache';
import { checkKeywordGaps, JD_KEYWORDS_VERSION } from './jd/keywords';
import { analyzeRelevance } from './jd/relevance';
import type { JdStore } from './jd/store';
import { DAILY_ROAST_LIMIT, type UsageStore, utcDay } from './limits';
import { dropFalseLinkClaims } from './links';
import type { RoastProgressState } from './progress';
import { buildRoastReport } from './report';
import type { RoastRunsStore, StoredRoastRun } from './runs-store';
import { rewriteTone } from './tone';
import { writeVerdict } from './verdict';

/**
 * P2.7 — the roast run lifecycle: input hash → cache → daily limit →
 * engine → persist. Blueprint rules enforced here:
 *
 * - "Results are cached by a hash of the resume, the job description
 *   and the prompt version" and "The same resume gives the same roast":
 *   a complete run with the same hash is returned as-is.
 * - "Cached results do not use the limit": a cache hit (or a run
 *   already in flight) consumes nothing.
 * - "3 Roasts per user per day": one atomic slot is taken BEFORE the
 *   engine runs and GIVEN BACK if the run fails — a failed roast never
 *   burns the user's day.
 * - "Changing the tone does not re-run the analysis": a tone request
 *   on an existing run only adds that tone's stored rewrites.
 *
 * The engine runs in-process under the client's pacer (the real 8/min
 * guard) — a run needs every section's result in hand to build one
 * report, which the per-section queue jobs (P2.3) cannot assemble yet.
 */

export interface RoastRunDeps {
  llm: LlmClient;
  resumes: ResumesStore;
  versions: VersionsStore;
  evidence: EvidenceStore;
  runs: RoastRunsStore;
  usage: UsageStore;
  jds: JdStore;
  dailyLimit?: number;
  now?: () => Date;
  /** P3.9 — the export renderer, to read an edited version back. */
  renderPdf?: (html: string) => Promise<Uint8Array>;
  log?: (line: string) => void;
  /**
   * P2.8 — live stage reports for the progress stream ("Watch progress
   * stream in: formatting, GitHub, then each section"). Stage names,
   * counts and one human line only — never resume content.
   */
  onProgress?: (runId: string, state: RoastProgressState) => void;
  /** P2.8 — the engine finished with this runId (success OR failure); the registry entry can go. */
  onSettled?: (runId: string) => void;
}

export interface StartRoastRequest {
  userId: string;
  resumeId: string;
  /** Default 'honest' = the stored neutral wording. */
  tone?: 'gentle' | 'honest' | 'savage';
  /** The optional job description; part of the cache key when present. */
  jdText?: string | null;
}

export type StartRoastResult =
  | { kind: 'not_found' }
  | { kind: 'not_ready' }
  /** P3.1 — every section is hidden or deleted. */
  | { kind: 'empty' }
  | { kind: 'limit'; used: number; limit: number }
  /** Complete run served from cache — free. */
  | { kind: 'cached'; run: StoredRoastRun }
  /** The same input is already running — joined, free. */
  | { kind: 'running'; run: StoredRoastRun }
  /** New run started; `done` settles when it finished (never rejects). */
  | { kind: 'started'; run: StoredRoastRun; done: Promise<void> };

const entryLinks = (sections: ProfileSection[]): string[][] =>
  sections
    .filter((s) => s.hidden !== true)
    .flatMap((s) => s.items.map((item) => item.links ?? []));

/**
 * P3.9 — after an edit, the uploaded PDF no longer describes the resume:
 * its page count, parse health, headings and links would keep reporting
 * what the user already fixed. Read our own export of the version instead.
 * Code only — this text never reaches an LLM. Null (unedited, or the print
 * or parse failed) means the upload's parse stands.
 */
async function readOwnExport(
  deps: RoastRunDeps,
  sections: ProfileSection[] | null,
  contact: Contact,
): Promise<ParsedResume | null> {
  if (sections === null || !deps.renderPdf) return null;
  try {
    const pdf = await deps.renderPdf(renderResumeHtml(sections, contact));
    return await parseResumePdf(pdf);
  } catch (err) {
    deps.log?.(
      `roast: export could not be read — using the upload (${err instanceof Error ? err.name : 'error'})`,
    );
    return null;
  }
}

export async function startRoast(
  deps: RoastRunDeps,
  req: StartRoastRequest,
): Promise<StartRoastResult> {
  const log = deps.log ?? (() => {});
  const limit = deps.dailyLimit ?? DAILY_ROAST_LIMIT;
  const tone = req.tone ?? 'honest';

  const owned = await deps.resumes.getOwnedResume(req.resumeId, req.userId);
  if (!owned) return { kind: 'not_found' };
  const version = await deps.versions.getBaseVersion(req.resumeId);
  if (owned.profileStatus !== 'ready' || !version) return { kind: 'not_ready' };

  // P3.1 — the roast reads what would be on the resume.
  const sections = roastSections(version.sections);
  if (sections.length === 0) return { kind: 'empty' };

  const jdText = req.jdText?.trim() || null;
  const promptVersion = jdText
    ? `${roastAnalysisPromptVersion({ jd: true })},jd-keywords@${JD_KEYWORDS_VERSION}`
    : roastAnalysisPromptVersion();
  const hash = computeRoastInputHash({
    sections,
    jdText,
    promptVersion,
    links: version.edited ? entryLinks(version.sections) : undefined,
  });

  const existing = await deps.runs.findByHash(version.id, hash);
  if (existing?.status === 'complete') {
    // A tone failure never costs the user the free cached report.
    await ensureTone(deps, existing.id, tone).catch(() => {
      log(`roast: tone ${tone} failed — neutral wording stands`);
    });
    log(`roast: cache hit run=${existing.id.slice(0, 8)} — free`);
    return {
      kind: 'cached',
      run: (await deps.runs.getRun(existing.id)) ?? existing,
    };
  }
  if (existing) return { kind: 'running', run: existing };

  // Keywords are read BEFORE a slot is taken, so a failure here costs
  // the user nothing.
  const jd = jdText
    ? { text: jdText, ...(await loadJd(deps.jds, req.userId, jdText)) }
    : null;

  const day = utcDay((deps.now ?? (() => new Date()))());
  const slot = await deps.usage.consumeRoast(req.userId, day, limit);
  if (!slot.allowed) return { kind: 'limit', used: slot.used, limit };

  const { run, created } = await deps.runs.createRun(
    version.id,
    hash,
    promptVersion,
    jd?.id ?? null,
  );
  if (!created) {
    // Lost a race to an identical request: that run is the roast, and
    // this request must not pay for it.
    await deps.usage.refundRoast(req.userId, day);
    return run.status === 'complete'
      ? { kind: 'cached', run }
      : { kind: 'running', run };
  }

  const done = executeRoast(deps, {
    runId: run.id,
    resumeId: req.resumeId,
    userId: req.userId,
    day,
    tone,
    jd,
    profile: {
      sections,
      contact: version.contact,
    },
    editedSections: version.edited ? version.sections : null,
  });
  return { kind: 'started', run, done };
}

async function executeRoast(
  deps: RoastRunDeps,
  job: {
    runId: string;
    resumeId: string;
    userId: string;
    day: string;
    tone: 'gentle' | 'honest' | 'savage';
    jd: { text: string; keywords: JdKeywords } | null;
    profile: Pick<ResumeProfile, 'sections' | 'contact'>;
    editedSections: ProfileSection[] | null;
  },
): Promise<void> {
  const log = deps.log ?? (() => {});
  // A section call can resolve after a sibling failed the run — it
  // must not re-create the registry entry settling just released.
  let settled = false;
  const emit = (state: RoastProgressState): void => {
    if (settled) return;
    deps.onProgress?.(job.runId, state);
  };
  const llm = withTransientRetry(deps.llm);
  try {
    // Registered BEFORE the first await: a second request must never see
    // this run as a dead one and fail it.
    emit({ stage: 'formatting', message: 'Reading formatting & structure…' });
    const uploaded = await deps.resumes.getParseResult(job.resumeId);
    if (!uploaded) throw new Error('parse result is gone');
    const parse =
      (await readOwnExport(deps, job.editedSections, job.profile.contact)) ??
      uploaded;
    const profile: ResumeProfile = { ...job.profile, warnings: parse.warnings };
    const evidence = await deps.evidence.listForResume(job.resumeId);

    // Engine steps 1-2: code checks, staged exactly as the blueprint
    // streams them ("formatting, GitHub, then each section").
    const codeFindings = [
      ...checkStructure({ profile, parse }),
      ...checkText({ profile, parse }),
    ];
    emit({ stage: 'evidence', message: 'Checking GitHub & coding profiles…' });
    codeFindings.push(...checkEvidence({ profile, parse, evidence }));
    // With a JD: keyword gaps in code, against everything the resume says.
    if (job.jd) {
      codeFindings.push(
        ...checkKeywordGaps(job.jd.keywords, [
          parse.text,
          ...profile.sections.map(renderSectionText),
        ]),
      );
    }
    // P3.1: edited text is masked again before any call, and section
    // quotes are checked against exactly what was sent.
    const llmSections = maskSections(profile.sections, profile.contact.name);
    // Step 3: one LLM call per section, progress per completion — the
    // pacer decides the order and the stream reports it as-is.
    const sectionsDone: number[] = [];
    const sectionsMessage = 'Analyzing each section of your resume…';
    emit({
      stage: 'sections',
      message: sectionsMessage,
      sectionsTotal: llmSections.length,
      sectionsDone: [],
    });
    const [analyzed, irrelevant] = await Promise.all([
      analyzeAllSections({ llm, log }, llmSections, undefined, (index) => {
        sectionsDone.push(index);
        emit({
          stage: 'sections',
          message: sectionsMessage,
          sectionsTotal: llmSections.length,
          sectionsDone: [...sectionsDone],
        });
      }),
      // With a JD: one more call, for irrelevant content.
      job.jd ? analyzeRelevance({ llm }, llmSections, job.jd.text) : [],
    ]);
    // Steps 4-5: validation + ratings, in code.
    const report = buildRoastReport({
      sections: llmSections,
      codeFindings,
      sectionFindings: [
        ...analyzed.map((a, sectionIndex) => ({
          sectionIndex,
          findings: dropFalseLinkClaims(
            a.findings,
            a.section,
            parse,
            profile.contact.name,
            llmSections,
          ),
        })),
        ...irrelevant,
      ],
    });
    // Step 6: verdict + strengths.
    emit({ stage: 'verdict', message: 'Writing the verdict…' });
    const verdict = await writeVerdict({ llm, log }, report);
    await deps.runs.completeRun(job.runId, {
      ratings: report.ratings,
      verdict: verdict.verdict,
      strengths: verdict.strengths,
      findings: report.findings,
    });
    log(
      `roast: run=${job.runId.slice(0, 8)} complete findings=${report.findings.length}`,
    );
    // Step 7: the requested tone. A tone failure never fails the roast —
    // the neutral report is already stored and complete.
    if (job.tone !== 'honest') {
      emit({ stage: 'tone', message: `Rewording in ${job.tone} tone…` });
    }
    try {
      await ensureTone(deps, job.runId, job.tone);
    } catch {
      log(
        `roast: run=${job.runId.slice(0, 8)} tone ${job.tone} failed — neutral wording stands`,
      );
    }
    emit({ stage: 'done', message: 'The roast is ready.' });
  } catch (err) {
    // Honest failure: mark it, give the slot back. Counts/messages only.
    await deps.runs.failRun(job.runId).catch(() => {});
    await deps.usage.refundRoast(job.userId, job.day).catch(() => {});
    log(
      `roast: run=${job.runId.slice(0, 8)} failed — slot refunded (${err instanceof Error ? err.name : 'error'})`,
    );
    return;
  } finally {
    // Whatever the outcome, the engine is finished with this runId —
    // release the live-registry entry LAST (a 'running' row with no
    // live entry is honestly read as interrupted; a complete row with
    // no entry tells the progress stream the tone has landed too).
    settled = true;
    deps.onSettled?.(job.runId);
  }
}

/**
 * Make sure `tone`'s rewrites exist for a complete run. Honest is the
 * stored neutral wording (nothing to do); an existing rewrite is never
 * re-made. Costs LLM requests but NOT a Roast slot (tone is wording
 * only).
 */
export async function ensureTone(
  deps: RoastRunDeps,
  runId: string,
  tone: 'gentle' | 'honest' | 'savage',
): Promise<void> {
  if (tone === 'honest') return;
  const run = await deps.runs.getRun(runId);
  if (run?.status !== 'complete' || !run.ratings || !run.verdict) return;
  if (run.toneTexts[tone as RewriteTone]) return;
  const report = {
    ratings: run.ratings,
    topFindings: [],
    findings: run.findings.map((f) => ({
      check: 'stored',
      category: f.category as FindingCategory,
      severity: f.severity,
      quote: f.quote,
      itemRef: f.itemRef,
      neutralReason: f.neutralReason,
      fixDirection: f.fixDirection,
    })),
    stats: { droppedQuotes: 0, mergedDuplicates: 0, cappedFindings: 0 },
  };
  const texts = await rewriteTone(
    { llm: withTransientRetry(deps.llm), log: deps.log },
    tone,
    report,
    { verdict: run.verdict, strengths: run.strengths ?? [] },
  );
  await deps.runs.saveToneTexts(runId, texts);
}
