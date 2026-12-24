import { randomUUID } from 'node:crypto';
import type { RoastRunsStore, StoredRoastRun } from './runs-store';

/** In-memory RoastRunsStore for service tests (no-Postgres convention). */
export function memoryRoastRunsStore(): RoastRunsStore & {
  runs: Map<string, StoredRoastRun>;
  /** runId -> the job_descriptions row it was created against. */
  jdIds: Map<string, string | null>;
} {
  const runs = new Map<string, StoredRoastRun>();
  const jdIds = new Map<string, string | null>();
  const live = (versionId: string, hash: string) =>
    [...runs.values()].find(
      (r) =>
        r.versionId === versionId &&
        r.inputHash === hash &&
        (r.status === 'running' || r.status === 'complete'),
    ) ?? null;
  return {
    runs,
    jdIds,
    async findByHash(versionId, hash) {
      return live(versionId, hash);
    },
    async createRun(versionId, inputHash, promptVersion, jdId = null) {
      const existing = live(versionId, inputHash);
      if (existing) return { run: existing, created: false };
      const run: StoredRoastRun = {
        id: randomUUID(),
        versionId,
        status: 'running',
        inputHash,
        promptVersion,
        ratings: null,
        verdict: null,
        strengths: null,
        toneTexts: {},
        findings: [],
      };
      runs.set(run.id, run);
      jdIds.set(run.id, jdId);
      return { run, created: true };
    },
    async completeRun(runId, result) {
      const run = runs.get(runId);
      if (!run) return;
      run.status = 'complete';
      run.ratings = result.ratings;
      run.verdict = result.verdict;
      run.strengths = result.strengths;
      run.findings = result.findings.map((f) => ({
        id: randomUUID(),
        category: f.category,
        severity: f.severity,
        quote: f.quote,
        itemRef: f.itemRef,
        neutralReason: f.neutralReason,
        fixDirection: f.fixDirection,
        toneTexts: {},
      }));
    },
    async failRun(runId) {
      const run = runs.get(runId);
      if (run) run.status = 'failed';
    },
    async saveToneTexts(runId, texts) {
      const run = runs.get(runId);
      if (!run) return;
      run.toneTexts[texts.tone] = {
        verdict: texts.verdict,
        strengths: texts.strengths,
      };
      run.findings.forEach((f, i) => {
        const t = texts.findings[i];
        if (t) f.toneTexts[texts.tone] = t;
      });
    },
    async latestComplete(versionId) {
      return (
        [...runs.values()]
          .reverse()
          .find((r) => r.versionId === versionId && r.status === 'complete') ??
        null
      );
    },
    async getRun(runId) {
      return runs.get(runId) ?? null;
    },
  };
}
