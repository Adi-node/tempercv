import { defineConfig } from 'vitest/config';

// Scaffold: shared and api have unit tests (node environment).
// apps/web joins this list when it gains tests of its own.
export default defineConfig({
  test: {
    projects: ['packages/shared', 'apps/api'],
  },
});
