import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const stripApiPrefix = (path: string) => path.replace(/^\/api\/v1/, '');

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api/v1/auth': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/profiles': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/admin/users': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/titles': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/genres': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/videos': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/admin/titles': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/uploads': {
        target: 'http://localhost:3003',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/playback': {
        target: 'http://localhost:3004',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/progress': {
        target: 'http://localhost:3005',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/me/continue-watching': {
        target: 'http://localhost:3005',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/me/history': {
        target: 'http://localhost:3005',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/me/list': {
        target: 'http://localhost:3005',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/me/ratings': {
        target: 'http://localhost:3005',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/recs': {
        target: 'http://localhost:3006',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      '/api/v1/me': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
    },
  },
});
