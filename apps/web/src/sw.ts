/// <reference lib="webworker" />
/**
 * Service worker: precaches the app shell so it opens offline, and flushes the command queue
 * (IndexedDB) through Background Sync when the app was closed while offline.
 */
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { flushQueue, HttpTransport } from '@todontist/client';
import { DexiePersistence } from '@todontist/client/dexie';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: (string | { url: string; revision: string | null })[];
};

interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}

self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// App routes open the cached shell, except API calls, uploads and the Access re-auth navigation.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/cdn-cgi\//, /[?&]reauth=/],
  }),
);

self.addEventListener('sync', (event) => {
  const e = event as SyncEvent;
  if (e.tag !== 'todontist-sync') return;
  e.waitUntil(
    (async () => {
      // If a window is open it syncs by itself; only work when the app is closed.
      const windows = await self.clients.matchAll({ type: 'window' });
      if (windows.length > 0) return;
      await flushQueue(new DexiePersistence(), new HttpTransport());
    })(),
  );
});
