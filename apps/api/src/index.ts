import { createApp } from './app';
import { DEFAULT_WEB_ORIGIN, getAuthConfig } from './auth/config';
import { realGoogleOauth } from './auth/google';
import { pgAuthStore } from './auth/pg-auth-store';
import { createDbPool } from './db/pool';
import { loadRepoEnv } from './env';
import { pgResumesStore } from './resumes/pg-resumes-store';

const NOT_CONFIGURED_HINT =
  'Google sign-in is not configured — set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (see .env.example)';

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

const server = createApp(
  db,
  {
    store: authStore,
    google: authConfig ? realGoogleOauth(authConfig) : null,
    webOrigin: authConfig?.webOrigin ?? DEFAULT_WEB_ORIGIN,
  },
  { store: pgResumesStore(db), authStore },
)
  .listen(port)
  .on('listening', () => {
    console.log(`tempercv-api listening on :${port}`);
  });

// Close the pool handle so tsx watch restarts and Ctrl-C exit cleanly.
async function shutdown(): Promise<void> {
  server.close();
  await db.end();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
