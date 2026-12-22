// The plugin kit's one-file demo host (plugin-kit/src/demo/export.ts builds it): the real renderer (AppShell, the chat,
// the plugin frame and its bridge host, the mail card) with a fake preload API, as one script and one style sheet so
// the kit can put both inline in a single HTML file. Never part of the app's build.
//
//   ACB_DEMO_OUT=<dir> npx vite build -c tests/plugin-demo/vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const out = process.env.ACB_DEMO_OUT
if (!out) throw new Error('ACB_DEMO_OUT is required (the kit builds this host into a folder of its own)')

export default defineConfig({
  root,
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.join(root, 'src'),
      // The kit's world reads its sample in Node; here the sample comes from the page.
      'node:fs': path.join(root, 'tests/plugin-demo/node-stub.ts'),
      'node:crypto': path.join(root, 'tests/plugin-demo/node-stub.ts'),    },
  },
  logLevel: 'warn',
  build: {
    outDir: out,
    emptyOutDir: true,
    // One file each: the kit puts them inline (a single HTML has no folder to load chunks, fonts or images from).
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 100_000,
    reportCompressedSize: false,
    rollupOptions: {
      input: path.join(root, 'tests/plugin-demo/index.html'),
      output: { inlineDynamicImports: true, entryFileNames: 'demo.js', assetFileNames: 'demo[extname]' },
    },
  },
  worker: { format: 'es', rollupOptions: { output: { inlineDynamicImports: true } } },
})
