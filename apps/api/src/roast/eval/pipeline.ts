/**
 * The real pipeline over in-memory stores, shared by the eval scripts
 * (eval-roast, eval-improve): parse → profile → evidence → roast. Only the
 * shared daily LLM counter lives in Postgres, and the caller provides the
 * client. Nothing here prints.
 */
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ParsedResume, ReportFinding } from '@tempercv/shared';
import { APICallError } from 'ai';
import { detectEvidenceTargets } from '../../evidence/detect';
import {
  createEvidenceDeadHandler,
  createEvidenceWorkHandler,
} from '../../evidence/handler';
import { memoryEvidenceStore } from '../../evidence/memory-evidence-store';
import { realEvidenceFetchers } from '../../evidence/system';
import type { LlmCallRequest, LlmClient } from '../../llm/client';
import { LlmCapacityError } from '../../llm/errors';
import { parseResumePdf } from '../../parse/parse-resume';
import { extractProfile } from '../../profile/extract';
import { extractContact } from '../../profile/extract-contact';
import { memoryResumesStore } from '../../resumes/memory-resumes-store';
import { memoryVersionsStore } from '../../versions/memory-versions-store';
import { memoryJdStore } from '../jd/memory-store';
import { memoryUsageStore } from '../limits';
import { memoryRoastRunsStore } from '../memory-runs-store';
import { type RoastRunDeps, startRoast } from '../run';
import type { StoredRoastRun } from '../runs-store';
import {
  type ContactSecrets,
  contactSecrets,
  countPrivacyHits,
} from './verify';

export const errorName = (err: unknown): string =>
  err instanceof Error ? err.name : 'UnknownError';

export interface EvalPdf {
  /** r1..rN by sorted file name: the only name that may be printed. */
  id: string;
  path: string;
  file: string;
}

export async function listPdfs(dir: string): Promise<EvalPdf[]> {
  return (await readdir(dir))
    .filter((f) => f.toLowerCase().endsWith('.pdf'))
    .sort()
    .map((file, i) => ({ id: `r${i + 1}`, path: join(dir, file), file }));
}

// ---------------------------------------------------------------- LLM wrapper

const RETRY_WAITS_MS = [10_000, 20_000, 40_000, 80_000];

function isTransient(err: unknown): boolean {
  if (!APICallError.isInstance(err)) return false;
  const status = err.statusCode ?? 0;
  return err.isRetryable || status === 429 || status >= 500;
}

export interface Meter {
  client: LlmClient;
  /** Reset per resume / per run. */
  secrets: ContactSecrets;
  rawFindings: number;
  privacyHits: number;
  calls: number;
  capacityHit: boolean;
}

export function meterClient(inner: LlmClient): Meter {
  const meter: Meter = {
    secrets: { name: null, emails: [], phones: [] },
    rawFindings: 0,
    privacyHits: 0,
    calls: 0,
    capacityHit: false,
    client: {
      async generate<T>(req: LlmCallRequest<T>): Promise<T> {
        meter.privacyHits += countPrivacyHits(
          `${req.system}\n\n${req.user}`,
          meter.secrets,
        );
        for (let attempt = 0; ; attempt++) {
          try {
            meter.calls += 1;
            const result = await inner.generate(req);
            const findings = (result as { findings?: unknown }).findings;
            // Section + relevance calls only: verdict has no findings.
            if (req.kind.startsWith('roast.') && Array.isArray(findings)) {
              meter.rawFindings += findings.length;
            }
            return result;
          } catch (err) {
            if (err instanceof LlmCapacityError) meter.capacityHit = true;
            if (!isTransient(err) || attempt >= RETRY_WAITS_MS.length) {
              throw err;
            }
            await new Promise((r) => setTimeout(r, RETRY_WAITS_MS[attempt]));
          }
        }
      },
    },
  };
  return meter;
}

// ------------------------------------------------------------------- pipeline

export function createWorld(llm: LlmClient) {
  const resumes = memoryResumesStore();
  const versions = memoryVersionsStore();
  const evidence = memoryEvidenceStore();
  const runs = memoryRoastRunsStore();
  // The stored run drops `check`; keep the report's own findings too.
  const reported = new Map<string, ReportFinding[]>();
  const complete = runs.completeRun;
  runs.completeRun = async (runId, result) => {
    reported.set(runId, result.findings);
    await complete(runId, result);
  };
  let lastFailure = 'RunFailed';
  const deps: RoastRunDeps = {
    llm,
    resumes,
    versions,
    evidence,
    runs,
    usage: memoryUsageStore(),
    jds: memoryJdStore(),
    dailyLimit: 1000,
    log: (line) => {
      lastFailure = /failed.*\((\w+)\)$/.exec(line)?.[1] ?? lastFailure;
    },
  };
  return {
    resumes,
    versions,
    evidence,
    runs,
    deps,
    reported,
    failure: () => lastFailure,
  };
}
export type World = ReturnType<typeof createWorld>;

export async function fetchEvidence(
  world: World,
  resumeId: string,
  parse: ParsedResume,
): Promise<void> {
  const stores = { resumes: world.resumes, evidence: world.evidence };
  const work = createEvidenceWorkHandler({
    ...stores,
    fetchers: realEvidenceFetchers,
    fetch: globalThis.fetch,
  });
  const dead = createEvidenceDeadHandler(stores);
  const targets = detectEvidenceTargets(parse);
  for (const source of ['github', 'leetcode', 'codeforces'] as const) {
    if (targets[source].length === 0) continue;
    const job = { kind: 'evidence', resumeId, source };
    try {
      await work(job, AbortSignal.timeout(300_000));
    } catch {
      // A failed evidence fetch never blocks: record it and go on.
      await dead(job, AbortSignal.timeout(10_000));
    }
  }
}

/** Parse a PDF and point the meter's privacy check at its contact values. */
export async function openResume(meter: Meter, bytes: Uint8Array) {
  const parse = await parseResumePdf(bytes);
  const contact = extractContact(parse);
  meter.secrets = contactSecrets(parse.text, contact);
  return { parse, contact };
}

/** Store a parsed resume and extract its profile into a base version. */
export async function extractResume(
  world: World,
  llm: LlmClient,
  title: string,
  parse: ParsedResume,
) {
  const userId = randomUUID();
  const resume = await world.resumes.createResume(userId, title, parse);
  await extractProfile(
    {
      resumes: world.resumes,
      versions: world.versions,
      llm,
      log: () => {},
    },
    resume.id,
  );
  const version = await world.versions.getBaseVersion(resume.id);
  if (!version) throw Object.assign(new Error(), { name: 'NoProfile' });
  return { userId, resumeId: resume.id, version };
}

export async function roast(
  world: World,
  meter: Meter,
  userId: string,
  resumeId: string,
  jdText: string | null,
): Promise<{ run: StoredRoastRun; findings: ReportFinding[] }> {
  meter.rawFindings = 0;
  const started = await startRoast(world.deps, { userId, resumeId, jdText });
  if (started.kind !== 'started') {
    throw Object.assign(new Error(), { name: `Roast_${started.kind}` });
  }
  await started.done;
  const run = await world.deps.runs.getRun(started.run.id);
  if (run?.status !== 'complete') {
    throw Object.assign(new Error(), { name: world.failure() });
  }
  return { run, findings: world.reported.get(run.id) ?? [] };
}
