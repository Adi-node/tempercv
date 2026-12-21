import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Load the repo-root .env (gitignored, user-owned — real secrets live there;
 * .env.example documents the keys without ever holding a secret).
 *
 * Verified against Node 26: process.loadEnvFile(path) parses and merges the
 * file, and never overrides an existing process.env entry, so shell-provided
 * env still wins. A missing file is a no-op — dev defaults apply.
 */
export function loadRepoEnv(): void {
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (!existsSync(envPath)) {
    return;
  }
  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    console.warn(
      `env: could not read ${envPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
