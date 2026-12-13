import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

/**
 * The guest page for shared projects: its own small build, with none of the owner's app in it. The guest listener
 * serves guest.html at /g/<share>/ and its files at /g/assets/<name> (flat names only).
 */
export default defineConfig({
  base: '/g/',
  publicDir: false,
  build: {
    outDir: 'dist-guest',
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: { input: fileURLToPath(new URL('./guest.html', import.meta.url)) },
  },
});
