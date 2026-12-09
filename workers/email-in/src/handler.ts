export interface Env {
  /** Base URL of the Todontist app, e.g. https://todont.example.net */
  APP_URL: string;
  /** Max accepted message size in bytes (string because it comes from [vars]). */
  MAX_BYTES?: string;
  /** Shared secret, same as INBOUND_EMAIL_SECRET in the app's .env. */
  INBOUND_EMAIL_SECRET: string;
  /** Cloudflare Access service token, so the request gets through Access. */
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  /** Comma list of allowed envelope senders. `@domain` entries allow a whole domain. */
  ALLOWED_SENDERS?: string;
}

/** The bits of ForwardableEmailMessage we use, so tests can pass a plain object. */
export interface InboundMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

export const INBOUND_PATH = '/api/v1/inbound-email';
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

/** Thrown for problems the sender should retry later (Email Routing turns a throw into a temp failure). */
export class TemporaryFailure extends Error {
  override name = 'TemporaryFailure';
}

export function parseAllowedSenders(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedSender(from: string, allowed: string[]): boolean {
  const addr = from.trim().toLowerCase();
  const at = addr.lastIndexOf('@');
  if (at < 1) return false;
  const domain = addr.slice(at);
  return allowed.some((a) => (a.startsWith('@') ? a === domain : a === addr));
}

function maxBytes(env: Env): number {
  const n = Number(env.MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_BYTES;
}

export async function handleEmail(message: InboundMessage, env: Env, fetchFn: FetchFn): Promise<void> {
  // 1. Sender allow-list (fail closed: an empty list rejects everything).
  const allowed = parseAllowedSenders(env.ALLOWED_SENDERS);
  if (!isAllowedSender(message.from, allowed)) {
    console.log(JSON.stringify({ msg: 'rejected sender', to: message.to }));
    message.setReject('Sender not allowed');
    return;
  }

  // 2. Size cap, checked before reading the body.
  const limit = maxBytes(env);
  if (message.rawSize > limit) {
    console.log(JSON.stringify({ msg: 'too large', size: message.rawSize, limit }));
    message.setReject(`Message too large (limit ${Math.floor(limit / (1024 * 1024))} MB)`);
    return;
  }

  if (!env.APP_URL || !env.INBOUND_EMAIL_SECRET) {
    throw new TemporaryFailure('Worker is missing APP_URL or INBOUND_EMAIL_SECRET');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'message/rfc822',
    Authorization: `Bearer ${env.INBOUND_EMAIL_SECRET}`,
    'X-Todontist-To': message.to,
    'X-Todontist-From': message.from,
  };
  if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
    headers['CF-Access-Client-Id'] = env.CF_ACCESS_CLIENT_ID;
    headers['CF-Access-Client-Secret'] = env.CF_ACCESS_CLIENT_SECRET;
  }

  // 3. Stream the raw message to the app. `redirect: manual` so an Access login
  //    redirect (service token missing/wrong) shows up as a 3xx instead of a 200 login page.
  const url = env.APP_URL.replace(/\/+$/, '') + INBOUND_PATH;
  let res: Response;
  try {
    res = await fetchFn(url, { method: 'POST', headers, body: message.raw, redirect: 'manual' });
  } catch (err) {
    throw new TemporaryFailure(`Todontist unreachable: ${(err as Error).message}`);
  }

  // 4. Map the app's answer onto SMTP outcomes.
  const status = res.status;
  if (status === 200 || status === 201) {
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('application/json')) {
      // A 200 that is not JSON is almost always an Access/login page, not the app.
      throw new TemporaryFailure(`Unexpected ${status} response (content-type ${ct || 'none'})`);
    }
    const body = (await res.json().catch(() => ({}))) as { taskId?: unknown };
    console.log(JSON.stringify({ msg: 'task created', taskId: body.taskId ?? null }));
    return;
  }
  if (status === 404) {
    message.setReject('Unknown address');
    return;
  }
  if (status === 413) {
    message.setReject('Message too large');
    return;
  }
  if (status === 401 || status === 403 || (status >= 300 && status < 400)) {
    // Our own misconfiguration (secret or Access token). Keep the mail retrying while it gets fixed.
    throw new TemporaryFailure(`Todontist refused the Worker (HTTP ${status}); check secrets / Access token`);
  }
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    message.setReject(`Rejected by Todontist (HTTP ${status})`);
    return;
  }
  throw new TemporaryFailure(`Todontist temporary error (HTTP ${status})`);
}
