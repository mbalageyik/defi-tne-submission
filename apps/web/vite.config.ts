import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static build for GitHub Pages: a relative base, so the app works from any sub-path, and a HashRouter in
// the app, so deep links need no server rewrites. @tne/sdk is a workspace package consumed as TypeScript
// source (no build step); `dedupe` keeps one copy of the libraries it shares with the app.
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'viem', 'wagmi', '@tanstack/react-query'],
  },
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1_500,
  },
});
