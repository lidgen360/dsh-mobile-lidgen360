import { defineConfig } from 'vite'

// `base: './'` keeps asset URLs relative, which Capacitor requires because the
// native WebView serves the local bundle from a non-root scheme.
export default defineConfig({
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
})
