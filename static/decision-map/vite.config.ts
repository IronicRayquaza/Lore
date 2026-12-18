import { defineConfig } from 'vite';

export default defineConfig({
  // Forge serves the page from a path it picks, so links must be relative.
  base: './',
  // The Map uses plain CSS. Ignore unrelated PostCSS configs above the repo.
  css: { postcss: { plugins: [] } },
  build: { outDir: 'build', emptyOutDir: true, chunkSizeWarningLimit: 700 },
});
