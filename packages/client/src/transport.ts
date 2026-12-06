import type { SyncRequest, SyncResponse } from '@todontist/sync';

/**
 * Cloudflare Access has expired the session: Access answers API calls with a redirect to its login
 * page, which fetch can't follow. Queued work stays in IndexedDB; the UI asks for a top-level
 * navigation so Access can sign the user in again.
 */
export class AccessSessionExpiredError extends Error {
  constructor() {
    super('Cloudflare Access session expired');
    this.name = 'AccessSessionExpiredError';
  }
}

/** The server rejected the request as a whole (HTTP 4xx other than 401). Retrying won't help. */
export class SyncRejectedError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'SyncRejectedError';
  }
}

/** The server or network failed; worth retrying later. */
export class SyncUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncUnavailableError';
  }
}

export interface Transport {
  sync(req: SyncRequest): Promise<SyncResponse>;
  /** Live "something changed" notifications. Returns an unsubscribe function. */
  subscribe?(onChange: (seq: number) => void): () => void;
}

export class HttpTransport implements Transport {
  constructor(
    private readonly base = '/api/v1',
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  async sync(req: SyncRequest): Promise<SyncResponse> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}/sync`, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(req),
      });
    } catch (e) {
      throw new SyncUnavailableError(e instanceof Error ? e.message : 'Network error');
    }
    if (res.type === 'opaqueredirect' || res.status === 401 || (res.status >= 300 && res.status < 400)) {
      throw new AccessSessionExpiredError();
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      throw new SyncUnavailableError(`Server answered ${res.status}`);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new SyncRejectedError(body.error ?? `Server answered ${res.status}`, res.status);
    }
    return (await res.json()) as SyncResponse;
  }

  subscribe(onChange: (seq: number) => void): () => void {
    if (typeof EventSource === 'undefined') return () => {};
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 2_000;
    let closed = false;
    const open = () => {
      source = new EventSource(`${this.base}/events`, { withCredentials: true });
      source.addEventListener('hello', () => {
        delay = 2_000;
        onChange(-1); // reconnected: check for anything missed
      });
      source.addEventListener('sync', (e) => {
        const seq = Number((JSON.parse((e as MessageEvent<string>).data) as { seq?: number }).seq);
        if (Number.isFinite(seq)) onChange(seq);
      });
      source.onerror = () => {
        // Browsers retry on their own unless the stream is closed for good (e.g. an Access redirect).
        if (source?.readyState !== EventSource.CLOSED || closed) return;
        retry = setTimeout(open, delay);
        delay = Math.min(delay * 2, 60_000);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      source?.close();
    };
  }
}
