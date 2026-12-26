import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  build: { target: 'safari17', chunkSizeWarningLimit: 1000 },
  esbuild: { jsx: 'automatic' },
})
