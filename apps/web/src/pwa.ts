/**
 * Service worker registration and updates. A new version installs in the background and waits; the
 * page offers "New version · Reload", which tells it to take over and then reloads. Checks for
 * updates when the app comes back to the foreground and every hour.
 */
import { showToast } from './ui/toast.js';

let prompted: ServiceWorker | null = null;

function offer(worker: ServiceWorker): void {
  if (prompted === worker) return;
  prompted = worker;
  showToast({
    message: 'A new version of Todontist is ready.',
    timeout: 0,
    action: {
      label: 'Reload',
      run: () => {
        reloading = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
        // If it was already active (another tab took it over), just reload.
        setTimeout(() => location.reload(), 1500);
      },
    },
  });
}

let reloading = false;

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  window.addEventListener('load', () => {
    sw.register('/sw.js')
      .then((reg) => {
        if (reg.waiting && sw.controller) offer(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          next?.addEventListener('statechange', () => {
            // "installed" with a controller = an update (not the first install).
            if (next.state === 'installed' && sw.controller) offer(next);
          });
        });
        const check = () => void reg.update().catch(() => {});
        document.addEventListener(
          'visibilitychange',
          () => document.visibilityState === 'visible' && check(),
        );
        setInterval(check, 60 * 60_000);
      })
      .catch((e: unknown) => console.warn('Service worker failed', e));
    sw.addEventListener('controllerchange', () => {
      if (reloading) location.reload();
    });
  });
}
