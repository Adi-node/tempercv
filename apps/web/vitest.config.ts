import { defineConfig } from 'vitest/config';

// P1.7 — the web app's pure display helpers (lib/format) test in node;
// component behavior is exercised live in the browser gate (P1.8).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
