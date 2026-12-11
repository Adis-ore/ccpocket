import { defineConfig } from 'tsup';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  entry: ['src/cli.ts'],
  format: ['esm'],
  clean: true,
  banner: { js: '#!/usr/bin/env node' },
  noExternal: ['@ccpocket/shared'],
  esbuildOptions(o) {
    o.alias = { '@ccpocket/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) };
  },
});
