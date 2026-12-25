import { createApp } from './app';
import { DEFAULT_WEB_ORIGIN, getAuthConfig } from './auth/config';
import { realGoogleOauth } from './auth/google';
import { pgAuthStore } from './auth/pg-auth-store';
import { createDbPool, DEFAULT_DATABASE_URL } from './db/pool';
import { loadRepoEnv } from './env';
import { pgEvidenceStore } from './evidence/pg-evidence-store';
import { createEvidenceSystem } from './evidence/system';
import { createPdfRenderer } from './export/pdf';
import { pgSuggestionsStore } from './improve/store';
import { createLlmSystem } from './llm/boss';
import { createAiSdkLlmClient, llmEnvConfig } from './llm/client';
import { pgLlmDailyCounter } from './llm/counter';
import { pgResumesStore } from './resumes/pg-resumes-store';
import { pgJdStore } from './roast/jd/pg-store';
import { pgUsageStore } from './roast/limits';
import { pgRoastRunsStore } from './roast/pg-runs-store';
import type { RoastProgressState } from './roast/progress';
import { createRoastProgressTracker } from './roast/progress';
import { ensureTone, startRoast } from './roast/run';
import { pgVersionsStore } from './versions/pg-versions-store';

const NOT_CONFIGURED_HINT =
  'Google sign-in is not configured — set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (see .env.example)';
const LLM_NOT_CONFIGURED_HINT =
  'LLM calls are not configured — profile extraction will mark resumes failed until GEMINI_API_KEY is set in .env';

loadRepoEnv();

const port = Number(process.env.PORT ?? 3000);
const db = createDbPool();

// One auth store instance feeds both routers (sessions protect upload too).
const authStore = pgAuthStore(db);

// Missing creds keep the API up (the P1.2 lesson) — sign-in 503s with the fix.
const authConfig = getAuthConfig();
if (!authConfig) {
  console.warn(`auth: ${NOT_CONFIGURED_HINT}`);
}

// P1.5 — the throttled LLM client + the pg-boss queue that drives profile
// extraction. One shared daily counter (pg) is the free-tier ceiling.
const llmEnv = llmEnvConfig();
if (!llmEnv.googleApiKey) {
  console.warn(`llm: ${LLM_NOT_CONFIGURED_HINT}`);
}
const llmClient = createAiSdkLlmClient({
  ...llmEnv,
  counter: pgLlmDailyCounter(db),
});

// One store instance each feeds both the routes and the queue handlers.
const resumesStore = pgResumesStore(db);
const versionsStore = pgVersionsStore(db);
const evidenceStore = pgEvidenceStore(db);

const llmSystem = createLlmSystem({
  // pg-boss owns its connections; point it at the same database.
  connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  resumes: resumesStore,
  versions: versionsStore,
  llm: llmClient,
});

// P1.6 — the evidence queue: one pg-boss job per (resume, source), fed
// by the detected links in the stored parse result.
const evidenceSystem = createEvidenceSystem({
  connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  resumes: resumesStore,
  evidence: evidenceStore,
});

// Evidence is fetched once at upload, and again only on the user's
// Refresh click (blueprint) — both paths are this one enqueue call.
const enqueueEvidence = (resumeId: string): Promise<void> =>
  evidenceSystem.enqueueEvidenceFetch(resumeId);

// P2.8 — the roast engine's HTTP + SSE wiring. The tracker is this
// process's live-run registry: the engine runs in-process (P2.7), so
// a runId in the tracker has an engine attached and a 'running' row
// without one died with the process.
const roastTracker = createRoastProgressTracker();
const roastRuns = pgRoastRunsStore(db);
const roastUsage = pgUsageStore(db);
const suggestionsStore = pgSuggestionsStore(db);
// One renderer: exports and re-roasts of edited versions share its queue.
const renderPdf = createPdfRenderer();
const roastDeps = {
  llm: llmClient,
  resumes: resumesStore,
  versions: versionsStore,
  evidence: evidenceStore,
  runs: roastRuns,
  usage: roastUsage,
  renderPdf,
  jds: pgJdStore(db),
  // Counts-only lines (run ids, findings counts, tone outcomes) — the
  // P2.7 engine logs through this; unwired, a tone failure would be
  // invisible in dev logs (caught live in the P2.8 proof).
  log: (line: string) => {
    console.log(line);
  },
  onProgress: (runId: string, state: RoastProgressState) => {
    roastTracker.set(runId, state);
  },
  onSettled: (runId: string) => {
    roastTracker.delete(runId);
  },
};

const server = createApp(
  db,
  {
    store: authStore,
    google: authConfig ? realGoogleOauth(authConfig) : null,
    webOrigin: authConfig?.webOrigin ?? DEFAULT_WEB_ORIGIN,
  },
  {
    store: resumesStore,
    authStore,
    onUploaded: (resumeId) => llmSystem.enqueueProfileExtraction(resumeId),
    onEvidence: enqueueEvidence,
    versions: versionsStore,
  },
  {
    store: evidenceStore,
    authStore,
    resumes: resumesStore,
    onRefresh: enqueueEvidence,
  },
  {
    authStore,
    resumes: resumesStore,
    versions: versionsStore,
    runs: roastRuns,
    usage: roastUsage,
    tracker: roastTracker,
    start: (req) => startRoast(roastDeps, req),
    applyTone: (runId, tone) => ensureTone(roastDeps, runId, tone),
  },
  {
    authStore,
    resumes: resumesStore,
    versions: versionsStore,
    runs: roastRuns,
    suggestions: suggestionsStore,
    renderPdf,
  },
  {
    authStore,
    resumes: resumesStore,
    versions: versionsStore,
    evidence: evidenceStore,
    suggestions: suggestionsStore,
    usage: roastUsage,
    llm: llmClient,
    jds: roastDeps.jds,
    runs: roastRuns,
    log: roastDeps.log,
  },
)
  .listen(port)
  .on('listening', () => {
    console.log(`tempercv-api listening on :${port}`);
  });

// The workers only start once the listener is up — one async boot.
void (async () => {
  try {
    await llmSystem.start();
    await evidenceSystem.start();
  } catch (err) {
    // Postgres down is already visible on /health; the API stays up.
    console.error(
      `queue systems failed to start: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
})();

// Close the pool handle so tsx watch restarts and Ctrl-C exit cleanly.
async function shutdown(): Promise<void> {
  server.close();
  try {
    await llmSystem.stop();
    await evidenceSystem.stop();
  } catch {
    // stopping during a boot failure is fine to ignore
  }
  await db.end();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
