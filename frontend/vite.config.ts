import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// In development the console reaches the API through this proxy, so no CORS setup is needed.
// A production build talks to VITE_API_URL instead (see .env.example).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // the boot screen names this address when the backend is not running (src/api/client.ts)
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
