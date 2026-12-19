import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = resolve(root, 'internal/web/static/dist/solid');

export default defineConfig({
  plugins: [solid()],
  build: {
    // es2022 keeps native class fields in the Solid runtime instead of
    // downlevelled helpers. Browser floor: Safari 14.1+.
    target: 'es2022',
    outDir,
    emptyOutDir: true,
    copyPublicDir: false,
    cssCodeSplit: false,
    modulePreload: false,
    license: { fileName: 'THIRD_PARTY_NOTICES.md' },
    rollupOptions: {
      input: resolve(root, 'internal/web/src/checkouts-solid/main.jsx'),
      output: {
        format: 'iife',
        entryFileNames: 'checkouts.js'
      }
    }
  }
});
