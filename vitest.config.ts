import { defineConfig } from 'vitest/config';

// Scaffold: shared and api have unit tests (node environment).
// apps/web joined with P1.7's pure display helpers (lib/format).
export default defineConfig({
  test: {
    projects: ['packages/shared', 'apps/api', 'apps/web'],
  },
});
