import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // The app lives under /app/ (the marketing site is at /). The service worker is still served
  // at /sw.js (scope /) so installed apps and push subscriptions keep working.
  base: '/app/',
  define: { __APP_VERSION__: JSON.stringify(process.env.APP_VERSION || 'dev') },
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // public/manifest.webmanifest is linked by hand (with credentials for Cloudflare Access).
      manifest: false,
      injectRegister: false,
      injectManifest: {
        rollupFormat: 'iife',
        globPatterns: ['**/*.{js,css,html,svg,webmanifest}'],
        // Entries are relative to the build; the worker runs from /sw.js, so prefix them.
        modifyURLPrefix: { '': '/app/' },
        // Unminified profiling builds are bigger than the 2 MiB default.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' },
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        // Libraries change rarely: in files of their own they stay cached between releases.
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return;
          if (/\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (id.includes('/@dnd-kit/')) return 'dnd';
          if (/\/(dexie|zod|ulid[a-z]*)\//.test(id)) return 'data';
        },
      },
    },
  },
});
