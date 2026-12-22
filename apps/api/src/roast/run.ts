import type {
  FindingCategory,
  ResumeProfile,
  RewriteTone,
} from '@tempercv/shared';
import type { EvidenceStore } from '../evidence/store';
import type { LlmClient } from '../llm/client';
import { roastAnalysisPromptVersion } from '../llm/prompts';
import type { ResumesStore } from '../resumes/store';
import type { VersionsStore } from '../versions/store';
import { analyzeAllSections } from './analyze';
import { checkEvidence } from './checks/evidence';
import { checkStructure } from './checks/structure';
import { checkText } from './checks/text';
import { computeRoastInputHash } from './hash';
import { DAILY_ROAST_LIMIT, type UsageStore, utcDay } from './limits';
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
  dailyLimit?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface StartRoastRequest {
  userId: string;
  resumeId: string;
  /** Default 'honest' = the stored neutral wording. */
  tone?: 'gentle' | 'honest' | 'savage';
  /** Reserved for the JD step; part of the cache key when present. */
  jdText?: string | null;
}

export type StartRoastResult =
  | { kind: 'not_found' }
  | { kind: 'not_ready' }
  | { kind: 'limit'; used: number; limit: number }
  /** Complete run served from cache — free. */
  | { kind: 'cached'; run: StoredRoastRun }
  /** The same input is already running — joined, free. */
  | { kind: 'running'; run: StoredRoastRun }
  /** New run started; `done` settles when it finished (never rejects). */
  | { kind: 'started'; run: StoredRoastRun; done: Promise<void> };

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

  const promptVersion = roastAnalysisPromptVersion();
  const hash = computeRoastInputHash({
    sections: version.sections,
    jdText: req.jdText ?? null,
    promptVersion,
  });

  const existing = await deps.runs.findByHash(version.id, hash);
  if (existing?.status === 'complete') {
    await ensureTone(deps, existing.id, tone);
    log(`roast: cache hit run=${existing.id.slice(0, 8)} — free`);
    return {
      kind: 'cached',
      run: (await deps.runs.getRun(existing.id)) ?? existing,
    };
  }
  if (existing) return { kind: 'running', run: existing };

  const day = utcDay((deps.now ?? (() => new Date()))());
  const slot = await deps.usage.consumeRoast(req.userId, day, limit);
  if (!slot.allowed) return { kind: 'limit', used: slot.used, limit };

  const { run, created } = await deps.runs.createRun(
    version.id,
    hash,
    promptVersion,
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
    profile: {
      sections: version.sections,
      contact: version.contact,
    },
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
    profile: Pick<ResumeProfile, 'sections' | 'contact'>;
  },
): Promise<void> {
  const log = deps.log ?? (() => {});
  try {
    const parse = await deps.resumes.getParseResult(job.resumeId);
    if (!parse) throw new Error('parse result is gone');
    const profile: ResumeProfile = { ...job.profile, warnings: parse.warnings };
    const evidence = await deps.evidence.listForResume(job.resumeId);

    // Engine steps 1-2: code checks.
    const codeFindings = [
      ...checkStructure({ profile, parse }),
      ...checkText({ profile, parse }),
      ...checkEvidence({ profile, parse, evidence }),
    ];
    // Step 3: one LLM call per section.
    const analyzed = await analyzeAllSections(
      { llm: deps.llm, log },
      profile.sections,
    );
    // Steps 4-5: validation + ratings, in code.
    const report = buildRoastReport({
      sections: profile.sections,
      codeFindings,
      sectionFindings: analyzed.map((a, sectionIndex) => ({
        sectionIndex,
        findings: a.findings,
      })),
    });
    // Step 6: verdict + strengths.
    const verdict = await writeVerdict({ llm: deps.llm, log }, report);
    await deps.runs.completeRun(job.runId, {
      ratings: report.ratings,
      verdict: verdict.verdict,
      strengths: verdict.strengths,
      findings: report.findings,
    });
    log(
      `roast: run=${job.runId.slice(0, 8)} complete findings=${report.findings.length}`,
    );
  } catch (err) {
    // Honest failure: mark it, give the slot back. Counts/messages only.
    await deps.runs.failRun(job.runId).catch(() => {});
    await deps.usage.refundRoast(job.userId, job.day).catch(() => {});
    log(
      `roast: run=${job.runId.slice(0, 8)} failed — slot refunded (${err instanceof Error ? err.name : 'error'})`,
    );
    return;
  }
  // Step 7: the requested tone. A tone failure never fails the roast —
  // the neutral report is already stored and complete.
  try {
    await ensureTone(deps, job.runId, job.tone);
  } catch {
    log(
      `roast: run=${job.runId.slice(0, 8)} tone ${job.tone} failed — neutral wording stands`,
    );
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
    { llm: deps.llm, log: deps.log },
    tone,
    report,
    { verdict: run.verdict, strengths: run.strengths ?? [] },
  );
  await deps.runs.saveToneTexts(runId, texts);
}
