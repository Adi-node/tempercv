import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Dev proxy so the SPA can reach the API without CORS in dev.
    // Real /api routes arrive in later steps; P1.1 ships only /health.
    proxy: {
      '/health': 'http://localhost:3000',
    },
  },
});
