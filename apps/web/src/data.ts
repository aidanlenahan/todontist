/**
 * The app's single sync client, plus React hooks and browser wiring (focus/online triggers,
 * background sync, Ctrl+Z). Components read data with useData() and write with dispatch().
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  HttpTransport,
  MemoryPersistence,
  SyncClient,
  type ClientSnapshot,
  type Persistence,
} from '@todontist/client';
import { DexiePersistence } from '@todontist/client/dexie';
import { remapUrlId } from './router.js';
import { dismissUndoToast } from './ui/toast.js';

export const BACKGROUND_SYNC_TAG = 'todontist-sync';

function persistence(): Persistence {
  return typeof indexedDB === 'undefined' ? new MemoryPersistence() : new DexiePersistence();
}

async function requestBackgroundSync(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.ready;
    const sync = (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } })
      ?.sync;
    await sync?.register(BACKGROUND_SYNC_TAG);
  } catch {
    // Not supported (Safari/Firefox): the queue is sent next time the app opens.
  }
}

export const client = new SyncClient({
  transport: new HttpTransport(),
  persistence: persistence(),
  onOffline: () => void requestBackgroundSync(),
  // Keep URLs pointing at objects created offline.
  onIdRemap: (tempId, realId) => remapUrlId(tempId, realId),
});

let started = false;

/** Starts syncing once and hooks up browser events. Safe to call more than once. */
export function startClient(): void {
  if (started) return;
  started = true;
  void client.start();
  // Ask the browser not to clear the offline copy (and unsent changes) when space runs low.
  void navigator.storage?.persist?.().catch(() => false);
  window.addEventListener('online', () => void client.retry());
  window.addEventListener('offline', () => client.wentOffline());
  window.addEventListener('focus', () => void client.syncNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void client.syncNow();
    else if (client.getSnapshot().pendingCount > 0) void requestBackgroundSync();
  });
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
    const id = client.getSnapshot().undo?.id;
    if (!client.undo()) return;
    e.preventDefault();
    if (id) dismissUndoToast(id);
  });
}

export function useData(): ClientSnapshot {
  return useSyncExternalStore(client.subscribe, client.getSnapshot);
}

/** The current time, refreshed every `everyMs` (views that depend on "today" re-render at midnight). */
export function useNow(everyMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/**
 * Sends the user to Cloudflare Access to sign in again. The `reauth` parameter makes the service
 * worker let this navigation through to the network instead of answering from its cache.
 */
export function signInAgain(): void {
  location.assign(
    `${location.pathname.startsWith('/app') ? location.pathname : '/app/'}?reauth=${Date.now()}`,
  );
}
