import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = `http://127.0.0.1:${process.env.EMULATOR_CONSOLE_PORT ?? 4590}`;

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/live': { target: api.replace('http', 'ws'), ws: true },
      '/api': { target: api },
    },
  },
  preview: { host: '127.0.0.1' },
});
