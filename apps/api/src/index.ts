import { createApp } from './app';
import { DEFAULT_WEB_ORIGIN, getAuthConfig } from './auth/config';
import { realGoogleOauth } from './auth/google';
import { pgAuthStore } from './auth/pg-auth-store';
import { createDbPool, DEFAULT_DATABASE_URL } from './db/pool';
import { loadRepoEnv } from './env';
import { createLlmSystem } from './llm/boss';
import { createAiSdkLlmClient, llmEnvConfig } from './llm/client';
import { pgLlmDailyCounter } from './llm/counter';
import { pgResumesStore } from './resumes/pg-resumes-store';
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

const llmSystem = createLlmSystem({
  // pg-boss owns its connections; point it at the same database.
  connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  resumes: resumesStore,
  versions: versionsStore,
  llm: llmClient,
});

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
    versions: versionsStore,
  },
)
  .listen(port)
  .on('listening', () => {
    console.log(`tempercv-api listening on :${port}`);
  });

// The worker only starts once the listener is up — one async boot.
void (async () => {
  try {
    await llmSystem.start();
  } catch (err) {
    // Postgres down is already visible on /health; the API stays up.
    console.error(
      `llm: queue system failed to start: ${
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
