/**
 * Installing the app and its icon badge. Chrome/Edge/Android fire `beforeinstallprompt`, which we
 * keep to show our own Install button; iOS Safari has no prompt, so we explain Share › Add to Home
 * Screen instead. The badge shows the Today count (overdue included) where the Badging API exists.
 */
import { useEffect, useSyncExternalStore } from 'react';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

export const isStandalone = () =>
  typeof matchMedia !== 'undefined' &&
  (matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true);

export const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export type InstallState = 'installed' | 'prompt' | 'ios' | 'manual';

export function installState(): InstallState {
  if (installed || isStandalone()) return 'installed';
  if (deferred) return 'prompt';
  if (isIOS()) return 'ios';
  return 'manual';
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    installState,
    () => 'manual' as const,
  );
}

/** Shows the browser's install dialog (only in state 'prompt'). */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  emit();
  return outcome === 'accepted';
}

export const INSTALL_HELP: Record<Exclude<InstallState, 'installed' | 'prompt'>, string> = {
  ios: 'In Safari, tap the Share button, then “Add to Home Screen”. Open Todontist from there to get notifications.',
  manual:
    'In Chrome or Edge, use the install icon at the right of the address bar, or the menu › “Install Todontist”. On Android, use the menu › “Add to Home screen”.',
};

export const badgeSupported = () => typeof navigator !== 'undefined' && 'setAppBadge' in navigator;

/** Keeps the app icon's badge in step with the count (0 or disabled clears it). */
export function useAppBadge(count: number, enabled: boolean): void {
  useEffect(() => {
    if (!badgeSupported()) return;
    const n = navigator as Navigator & {
      setAppBadge(n?: number): Promise<void>;
      clearAppBadge(): Promise<void>;
    };
    (enabled && count > 0 ? n.setAppBadge(count) : n.clearAppBadge()).catch(() => {});
  }, [count, enabled]);
}
