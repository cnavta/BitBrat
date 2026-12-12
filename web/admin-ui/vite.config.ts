import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/** The contracts shared with the server (Zod schemas and types). The file imports only `zod`. */
const contracts = fileURLToPath(new URL('../../src/types/tool-workbench.ts', import.meta.url));
/** Where the dev server forwards `/api` and `/auth` (a local admin-ui Bit). */
const target = process.env.ADMIN_UI_DEV_TARGET ?? 'http://localhost:3010';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@contracts': contracts },
    // The contracts file lives outside this package: make it use this package's Zod, so there is one copy.
    dedupe: ['zod'],
  },
  server: {
    port: 5173,
    fs: { allow: ['../..'] },
    proxy: { '/api': target, '/auth': target },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The Bit sends `default-src 'self'`: no inlined assets and no inline polyfill script.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
  },
});
