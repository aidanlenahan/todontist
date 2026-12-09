/** Settings › Integrations, Backups and Data: calls to the server's admin routes. */
import { apiFetch } from '../api.js';

export const WIPE_PHRASE = 'delete everything';

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Backup {
  name: string;
  size: number;
  createdAt: string;
  kind: 'daily' | 'manual' | 'before-restore' | 'before-wipe' | 'before-upgrade';
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const listApiTokens = () => apiFetch<{ tokens: ApiToken[] }>('/tokens').then((r) => r.tokens);
export const createApiToken = (name: string) =>
  apiFetch<{ token: string; info: ApiToken }>('/tokens', json('POST', { name }));
export const revokeApiToken = (id: string) =>
  apiFetch(`/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const listBackups = () => apiFetch<{ backups: Backup[] }>('/backups').then((r) => r.backups);
export const takeBackup = () => apiFetch<{ backup: Backup }>('/backups', json('POST'));

/** Errors carry a sentence to show. */
async function send<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { ...init, credentials: 'same-origin' });
  } catch {
    throw new Error('Couldn’t reach the server. Are you online?');
  }
  const body = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(body.message ?? fallback);
  return body;
}

export const restoreBackup = (file: File) =>
  send<{ tasks: number; projects: number; safetyBackup: string }>(
    '/backups/restore',
    { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file },
    'The restore didn’t work. Nothing was changed.',
  );

export const wipeEverything = (confirm: string) =>
  send<{ safetyBackup: string }>('/data/wipe', json('POST', { confirm }), 'Couldn’t delete everything.');
