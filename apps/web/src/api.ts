/**
 * Thrown when Cloudflare Access has expired the session: Access answers API calls with a
 * redirect to its login page, which a fetch cannot follow. The UI then asks for a top-level
 * reload so Access can sign the user in again. Queued work must survive this (Phase 3).
 */
export class AccessSessionExpiredError extends Error {
  constructor() {
    super('Cloudflare Access session expired');
    this.name = 'AccessSessionExpiredError';
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: 'same-origin',
    redirect: 'manual',
    headers: { accept: 'application/json', ...init.headers },
  });
  if (res.type === 'opaqueredirect' || res.status === 401) throw new AccessSessionExpiredError();
  if (!res.ok) throw new Error(`API ${path} failed: ${res.status}`);
  return (await res.json()) as T;
}
