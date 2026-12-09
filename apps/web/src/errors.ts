/**
 * Sends uncaught errors to the server (POST /api/v1/client-errors), so a crash on your phone
 * shows up in Settings › About. At most 10 reports per page load, each message once.
 */
const sent = new Set<string>();
const MAX = 10;

/** Noise that isn't ours: browser extensions, a harmless layout warning, network blips. */
function ignorable(message: string, stack: string): boolean {
  return (
    /ResizeObserver loop/.test(message) ||
    /(chrome|moz|safari)-extension:\/\//.test(stack) ||
    /^(Failed to fetch|NetworkError|Load failed|The network connection was lost)/.test(message)
  );
}

export function reportError(err: unknown, context = ''): void {
  const e = err instanceof Error ? err : new Error(String(err));
  const message = `${context ? `${context}: ` : ''}${e.message || e.name}`.slice(0, 1000);
  const stack = (e.stack ?? '').slice(0, 8000);
  if (ignorable(message, stack) || sent.has(message) || sent.size >= MAX) return;
  sent.add(message);
  void fetch('/api/v1/client-errors', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, stack, url: location.pathname, version: __APP_VERSION__ }),
    keepalive: true,
  }).catch(() => {});
}

export function installErrorReporting(): void {
  window.addEventListener('error', (ev) => reportError(ev.error ?? ev.message));
  window.addEventListener('unhandledrejection', (ev) => reportError(ev.reason, 'Unhandled promise'));
}
