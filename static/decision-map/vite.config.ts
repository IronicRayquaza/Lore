import { defineConfig } from 'vite';

export default defineConfig({
  // Forge serves the page from a path it picks, so links must be relative.
  base: './',
  build: { outDir: 'build', emptyOutDir: true, chunkSizeWarningLimit: 700 },
});
