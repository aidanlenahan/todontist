/// <reference lib="webworker" />
/**
 * Service worker: precaches the app shell so it opens offline, and flushes the command queue
 * (IndexedDB) through Background Sync when the app was closed while offline.
 */
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { flushQueue, HttpTransport } from '@todontist/client';
import { DexiePersistence } from '@todontist/client/dexie';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: (string | { url: string; revision: string | null })[];
};

interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}

// A new version waits until the page says so ("New version — Reload"), so it never swaps code
// under someone mid-edit. Pages that predate the prompt are told to reload anyway.
self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// App routes open the cached shell, except the Access re-auth navigation.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/app/index.html'), {
    // Only the app's own pages: the marketing site at / always comes from the network.
    allowlist: [/^\/app(\/|$)/],
    denylist: [/^\/api\//, /^\/cdn-cgi\//, /[?&]reauth=/],
  }),
);

// Attachments never change once uploaded (the id is in the path): keep recent ones for offline use.
registerRoute(
  ({ url, request }) =>
    url.origin === self.location.origin &&
    url.pathname.startsWith('/api/v1/uploads/') &&
    request.method === 'GET',
  new CacheFirst({
    cacheName: 'attachments',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 60, purgeOnQuotaError: true }),
    ],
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

// ── Notifications ────────────────────────────────────────────────────────

interface PushMessage {
  id: string;
  title: string;
  body: string;
  url: string;
  taskId: string | null;
  urgent: boolean;
  actions: boolean;
}

const tellWindows = async (msg: unknown) => {
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(msg);
};

const post = (path: string, body: unknown = {}) =>
  fetch(`/api/v1${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.ok);

self.addEventListener('push', (event) => {
  let m: PushMessage;
  try {
    m = event.data!.json() as PushMessage;
  } catch {
    return;
  }
  const options: NotificationOptions & { actions?: { action: string; title: string }[]; renotify?: boolean } =
    {
      body: m.body,
      tag: m.taskId ?? m.id,
      renotify: true,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      requireInteraction: m.urgent,
      data: m,
      actions: m.actions
        ? [
            { action: 'complete', title: 'Complete' },
            { action: 'snooze10', title: 'Snooze 10 min' },
            { action: 'snooze60', title: 'Snooze 1 h' },
          ]
        : [],
    };
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(m.title, options),
      tellWindows({ type: 'notification' }),
    ]),
  );
});

async function openApp(url: string): Promise<void> {
  const windows = (await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  })) as WindowClient[];
  const win = windows.find((w) => new URL(w.url).origin === self.location.origin);
  if (win) {
    await win.focus();
    win.postMessage({ type: 'navigate', url });
    return;
  }
  await self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  const m = event.notification.data as PushMessage | undefined;
  event.notification.close();
  if (!m) return;
  event.waitUntil(
    (async () => {
      try {
        if (event.action === 'complete') {
          if (await post(`/notifications/${m.id}/complete`))
            return void (await tellWindows({ type: 'notification' }));
        } else if (event.action === 'snooze10' || event.action === 'snooze60') {
          const minutes = event.action === 'snooze10' ? 10 : 60;
          if (await post(`/notifications/${m.id}/snooze`, { minutes }))
            return void (await tellWindows({ type: 'notification' }));
        } else {
          void post('/notifications/read', { ids: [m.id] }).catch(() => {});
        }
      } catch {
        // Offline or signed out: fall through and open the app instead.
      }
      await openApp(m.url);
    })(),
  );
});

// The browser rotated the subscription: register the new one with the same key.
self.addEventListener('pushsubscriptionchange', (event) => {
  const e = event as ExtendableEvent & { oldSubscription?: PushSubscription | null };
  e.waitUntil(
    (async () => {
      const res = await fetch('/api/v1/notify/config', { credentials: 'same-origin' });
      if (!res.ok) return;
      const cfg = (await res.json()) as { push: { publicKey: string } | null };
      if (!cfg.push) return;
      const key = Uint8Array.from(atob(cfg.push.publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
        c.charCodeAt(0),
      );
      const sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
      const json = sub.toJSON();
      await post('/push/subscriptions', { endpoint: json.endpoint, keys: json.keys, device: 'Renewed' });
      if (e.oldSubscription) await post('/push/unsubscribe', { endpoint: e.oldSubscription.endpoint });
    })(),
  );
});
