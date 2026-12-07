/** Notification history (server-side, polled) and this device's Web Push subscription. */
import { useEffect, useSyncExternalStore } from 'react';
import { apiFetch } from './api.js';

export interface NotificationItem {
  id: string;
  kind: string;
  taskId: string | null;
  title: string;
  body: string;
  url: string;
  fireAt: string;
  sentAt: string | null;
  channels: Record<string, string> | null;
  readAt: string | null;
}

export interface NotifyConfig {
  push: { publicKey: string } | null;
  ntfy: { url: string; topic: string; subscribeUrl: string } | null;
  email: boolean;
}

export interface Device {
  id: string;
  device: string;
  service: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastError: string | null;
}

// ── History store ─────────────────────────────────────────────────────────

let snapshot: { items: NotificationItem[]; unread: number; loaded: boolean } = {
  items: [],
  unread: 0,
  loaded: false,
};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export async function refreshNotifications(): Promise<void> {
  try {
    const r = await apiFetch<{ items: NotificationItem[]; unread: number }>('/notifications?limit=50');
    snapshot = { ...r, loaded: true };
    emit();
  } catch {
    // Offline: keep what we have.
  }
}

export function useNotifications() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

const postJson = <T>(path: string, body: unknown = {}) =>
  apiFetch<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export async function markRead(ids?: string[]): Promise<void> {
  const now = new Date().toISOString();
  snapshot = {
    ...snapshot,
    items: snapshot.items.map((n) => (!ids || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? now } : n)),
    unread: ids ? snapshot.items.filter((n) => !n.readAt && !ids.includes(n.id)).length : 0,
  };
  emit();
  await postJson('/notifications/read', ids ? { ids } : {}).catch(() => {});
}

export async function clearNotifications(): Promise<void> {
  snapshot = { items: [], unread: 0, loaded: true };
  emit();
  await postJson('/notifications/clear').catch(() => {});
}

export const snoozeNotification = (id: string, minutes: number) =>
  postJson<{ ok: boolean; fireAt: string }>(`/notifications/${id}/snooze`, { minutes });

export const completeFromNotification = (id: string) =>
  postJson<{ ok: boolean }>(`/notifications/${id}/complete`);

/** Keeps the bell's count fresh: on load, every minute while visible, and when a push arrives. */
export function useNotificationPolling(onNavigate: (url: string) => void): void {
  useEffect(() => {
    void refreshNotifications();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshNotifications();
    }, 60_000);
    const onVisible = () => document.visibilityState === 'visible' && void refreshNotifications();
    document.addEventListener('visibilitychange', onVisible);
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: string } | null;
      if (d?.type === 'notification') void refreshNotifications();
      if (d?.type === 'navigate' && d.url) onNavigate(d.url);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, [onNavigate]);
}

// ── Config, devices, tests ────────────────────────────────────────────────

export const getNotifyConfig = () => apiFetch<NotifyConfig>('/notify/config');
export const listDevices = () => apiFetch<{ items: Device[] }>('/push/subscriptions').then((r) => r.items);
export const removeDevice = (id: string) => postJson('/push/unsubscribe', { id });
export const sendTest = (channel?: 'push' | 'ntfy' | 'email') =>
  postJson<{ result: Record<string, string> }>('/notify/test', channel ? { channel } : {}).then(
    (r) => r.result,
  );

// ── This device ───────────────────────────────────────────────────────────

export const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;
export const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export type DeviceState = 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on';

export async function deviceState(): Promise<{ state: DeviceState; endpoint?: string }> {
  if (!pushSupported()) return { state: isIos() && !isStandalone() ? 'needs-install' : 'unsupported' };
  if (Notification.permission === 'denied') return { state: 'denied' };
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub ? { state: 'on', endpoint: sub.endpoint } : { state: 'off' };
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua) || isIos()
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  return `${browser} on ${os}${isStandalone() ? ' (app)' : ''}`;
}

/** Asks for permission and registers this browser for push. Returns an error message or null. */
export async function enablePush(publicKey: string): Promise<string | null> {
  if (!pushSupported()) return 'This browser can’t receive push notifications.';
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return 'The app isn’t installed in this browser yet. Reload the page and try again.';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted')
    return 'Notifications are blocked for this site. Allow them in the browser’s site settings.';
  try {
    let sub = await reg.pushManager.getSubscription();
    sub ??= await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    });
    const json = sub.toJSON();
    await postJson('/push/subscriptions', { endpoint: json.endpoint, keys: json.keys, device: deviceName() });
    return null;
  } catch (e) {
    return `Couldn’t turn on push: ${e instanceof Error ? e.message : String(e)}`;
  }
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await postJson('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
