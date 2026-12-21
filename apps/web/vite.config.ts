import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Dev proxy so the SPA can reach the API without CORS in dev.
    // P1.1: /health. P1.3: /api — the sign-in link, /api/auth/me and
    // /api/auth/logout; /api/auth/google just 302s to Google.
    proxy: {
      '/health': 'http://localhost:3000',
      '/api': 'http://localhost:3000',
    },
  },
});
