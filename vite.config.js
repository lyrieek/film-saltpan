import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteFastify } from '@fastify/vite/plugin';

export default defineConfig({
  root: resolve(import.meta.dirname, 'client'),
  plugins: [react(), viteFastify({ spa: true })],
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
  },
});
