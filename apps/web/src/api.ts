import { AccessSessionExpiredError } from '@todontist/client';

export { AccessSessionExpiredError };

/** Plain JSON GET/POST to the API for things outside the sync protocol (uploads, history). */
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
