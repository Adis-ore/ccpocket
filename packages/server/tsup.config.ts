import { defineConfig } from 'tsup';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  clean: true,
  noExternal: ['@ccpocket/shared'],
  esbuildOptions(o) {
    o.alias = { '@ccpocket/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) };
  },
});
