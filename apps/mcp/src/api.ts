/** A tiny client for Todontist's REST API (see /api/v1/docs). */
export interface ApiConfig {
  url: string;
  token: string;
  accessClientId?: string;
  accessClientSecret?: string;
  fetchImpl?: typeof fetch;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function configFromEnv(env: NodeJS.ProcessEnv): ApiConfig {
  const url = env.TODONTIST_URL?.replace(/\/+$/, '');
  const token = env.TODONTIST_TOKEN;
  if (!url || !token)
    throw new Error(
      'Set TODONTIST_URL (e.g. https://todo.example.com) and TODONTIST_TOKEN (Settings › Integrations › API tokens).',
    );
  return {
    url,
    token,
    accessClientId: env.CF_ACCESS_CLIENT_ID || undefined,
    accessClientSecret: env.CF_ACCESS_CLIENT_SECRET || undefined,
  };
}

export function createApi(cfg: ApiConfig) {
  const f = cfg.fetchImpl ?? fetch;
  return async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${cfg.token}`,
      accept: 'application/json',
    };
    if (cfg.accessClientId && cfg.accessClientSecret) {
      headers['cf-access-client-id'] = cfg.accessClientId;
      headers['cf-access-client-secret'] = cfg.accessClientSecret;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await f(`${cfg.url}/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status >= 300 && res.status < 400)
      throw new ApiError(
        res.status,
        'Cloudflare Access sent a login page: set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (an Access service token).',
      );
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new ApiError(res.status, data?.error ?? `HTTP ${res.status}`);
    return data as T;
  };
}
